import { randomUUID } from "node:crypto";
import { validateAvatarUrl } from "../validation.ts";
import { ProfileError } from "./errors.ts";
import {
  DEFAULT_PROFILE_CONFIG,
  type AdminProfileView,
  type AvatarState,
  type OwnerProfileView,
  type ProfileAuditRecord,
  type ProfileConfig,
  type ProfileDeps,
  type ProfileRecord,
  type ProfileSnapshot,
  type ProfileUpdateResult,
  type PublicProfileView,
  type ViewerContext,
  type Visibility,
} from "./types.ts";
import {
  initialsFor,
  normalizeProfileHandle,
  validateActorAccountId,
  validateProfilePatch,
} from "./validation.ts";

/**
 * Profile service (steps 51-55). Field-level visibility is decided
 * here, in one place, for API and screen alike: hidden fields are
 * absent from the answer, not merely unrendered. The actor/viewer
 * always comes from the host session context, never the request body.
 */
export class ProfileService {
  private readonly deps: ProfileDeps;
  private readonly config: ProfileConfig;
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(deps: ProfileDeps) {
    if (!deps?.store) throw new TypeError("ProfileService needs a store");
    this.deps = deps;
    this.config = { ...DEFAULT_PROFILE_CONFIG, ...deps.config };
    for (const [key, value] of Object.entries(this.config)) {
      if (!Number.isFinite(value) || value <= 0) {
        throw new TypeError(`profile config ${key} must be positive`);
      }
    }
    this.now = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? (() => randomUUID());
  }

  /** Effective profile: a missing row means defaults at version 0. */
  private effective(snapshot: ProfileSnapshot): ProfileRecord {
    return snapshot.profile ?? {
      accountId: snapshot.account.id,
      displayName: snapshot.account.handle,
      bio: "",
      locale: "bn",
      bioVisibility: "public",
      localeVisibility: "private",
      avatarVisibility: "public",
      version: 0,
      updatedAt: "",
      legacyAvatarUrl: null,
    };
  }

  private async avatar(
    snapshot: ProfileSnapshot,
    visible: boolean,
  ): Promise<{ url: string | null; state: AvatarState }> {
    if (!visible) return { url: null, state: "initials" };
    let raw: unknown;
    if (this.deps.avatarPort) {
      try {
        const result = await this.deps.avatarPort.avatarFor(snapshot.account.id);
        if (result === null || result === undefined) {
          return { url: null, state: "initials" };
        }
        raw = result.url;
      } catch {
        return { url: null, state: "unavailable" };
      }
    } else {
      raw = snapshot.profile?.legacyAvatarUrl ?? null;
      if (raw === null) return { url: null, state: "initials" };
    }
    try {
      const url = validateAvatarUrl(raw);
      return url
        ? { url, state: "photo" }
        : { url: null, state: "initials" };
    } catch {
      // A broken/hostile URL from the photo result never reaches a screen.
      return { url: null, state: "unavailable" };
    }
  }

  private async canSee(
    visibility: Visibility,
    snapshot: ProfileSnapshot,
    viewer: ViewerContext | undefined,
    isOwner: boolean,
  ): Promise<boolean> {
    if (isOwner || visibility === "public") return true;
    if (visibility === "private") return false;
    // members: signed-in viewer + tenant context + host membership proof.
    const viewerId = viewer?.accountId;
    const tenantId = viewer?.tenantId;
    if (
      typeof viewerId !== "string" || viewerId.length === 0 ||
      typeof tenantId !== "string" || tenantId.length === 0 ||
      tenantId.length > 128 || /[\s\u0000-\u001f\u007f]/.test(tenantId) ||
      !this.deps.sharesTenant
    ) {
      return false;
    }
    try {
      return (await this.deps.sharesTenant(
        viewerId, snapshot.account.id, tenantId)) === true;
    } catch {
      return false;
    }
  }

  private async publicView(
    snapshot: ProfileSnapshot,
    viewer: ViewerContext | undefined,
  ): Promise<PublicProfileView> {
    const profile = this.effective(snapshot);
    const isOwner = viewer?.accountId === snapshot.account.id;
    const [bioVisible, localeVisible, avatarVisible] = await Promise.all([
      this.canSee(profile.bioVisibility, snapshot, viewer, isOwner),
      this.canSee(profile.localeVisibility, snapshot, viewer, isOwner),
      this.canSee(profile.avatarVisibility, snapshot, viewer, isOwner),
    ]);
    const avatar = await this.avatar(snapshot, avatarVisible);
    const view: PublicProfileView = {
      handle: snapshot.account.handle,
      displayName: profile.displayName,
      initials: initialsFor(profile.displayName, snapshot.account.handle),
      avatarUrl: avatar.url,
      avatarState: avatar.state,
      verificationLevel: snapshot.account.verificationLevel,
      canEdit: isOwner,
    };
    if (bioVisible) view.bio = profile.bio;
    if (localeVisible) view.locale = profile.locale;
    return view;
  }

  private nameChangeSummary(snapshot: ProfileSnapshot): OwnerProfileView["nameChanges"] {
    const nowMs = this.now().getTime();
    const sinceMs = nowMs - this.config.nameChangeWindowMs;
    const recent = snapshot.nameChangeAts
      .map((at) => Date.parse(at))
      .filter((at) => Number.isFinite(at) && at >= sinceMs)
      .sort((a, b) => a - b);
    const limit = this.config.maxNameChangesPerWindow;
    return {
      used: recent.length,
      limit,
      windowDays: Math.round(this.config.nameChangeWindowMs / 86_400_000),
      remaining: Math.max(0, limit - recent.length),
      nextAllowedAt: recent.length >= limit && recent.length > 0
        ? new Date(recent[recent.length - limit]! + this.config.nameChangeWindowMs)
          .toISOString()
        : null,
    };
  }

  private async ownerView(snapshot: ProfileSnapshot): Promise<OwnerProfileView> {
    const profile = this.effective(snapshot);
    const avatar = await this.avatar(snapshot, true);
    return {
      handle: snapshot.account.handle,
      displayName: profile.displayName,
      bio: profile.bio,
      locale: profile.locale,
      visibility: {
        bio: profile.bioVisibility,
        locale: profile.localeVisibility,
        avatar: profile.avatarVisibility,
      },
      initials: initialsFor(profile.displayName, snapshot.account.handle),
      avatarUrl: avatar.url,
      avatarState: avatar.state,
      verificationLevel: snapshot.account.verificationLevel,
      status: snapshot.account.status,
      version: profile.version,
      updatedAt: snapshot.profile ? profile.updatedAt : null,
      nameChanges: this.nameChangeSummary(snapshot),
      canEdit: true,
      publicPreview: await this.publicView(snapshot, undefined),
    };
  }

  /** Store failures never leak raw: mapped, detail-free PROFILE_FAILED. */
  private async guardStore<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof ProfileError) throw error;
      throw new ProfileError("PROFILE_FAILED");
    }
  }

  private async ownSnapshot(actorRaw: unknown): Promise<ProfileSnapshot> {
    const actor = validateActorAccountId(actorRaw);
    const snapshot = await this.guardStore(
      () => this.deps.store.findByAccountId(actor));
    if (!snapshot) throw new ProfileError("PROFILE_NOT_FOUND");
    if (snapshot.account.status === "closed") {
      throw new ProfileError("ACCOUNT_CLOSED");
    }
    return snapshot;
  }

  async getOwnProfile(actorRaw: unknown): Promise<OwnerProfileView> {
    return this.ownerView(await this.ownSnapshot(actorRaw));
  }

  /** Public/member view by handle. Pending, closed and unknown agree. */
  async getProfileByHandle(
    handleRaw: unknown,
    viewer?: ViewerContext,
  ): Promise<PublicProfileView> {
    const handle = normalizeProfileHandle(handleRaw);
    const snapshot = handle
      ? await this.guardStore(() => this.deps.store.findByHandle(handle))
      : undefined;
    if (!snapshot || snapshot.account.status !== "active") {
      throw new ProfileError("PROFILE_NOT_FOUND");
    }
    return this.publicView(snapshot, viewer);
  }

  /** Exactly what the public sees; pending accounts are not published. */
  async previewOwnPublicProfile(
    actorRaw: unknown,
  ): Promise<{ published: boolean; profile: PublicProfileView }> {
    const snapshot = await this.ownSnapshot(actorRaw);
    return {
      published: snapshot.account.status === "active",
      profile: await this.publicView(snapshot, undefined),
    };
  }

  /**
   * Admin view. Admin proof is checked before any lookup, so a
   * non-admin learns nothing about whether the handle exists. Every
   * admin view is audit-recorded first; if the record cannot be
   * written, no private data leaves (fail closed). Closed accounts
   * answer a tombstone without name/bio/locale/photo/settings.
   */
  async getAdminProfile(
    viewer: ViewerContext,
    handleRaw: unknown,
  ): Promise<AdminProfileView> {
    if (viewer?.isPlatformAdmin !== true) {
      throw new ProfileError("PERMISSION_DENIED");
    }
    const actor = validateActorAccountId(viewer.accountId);
    const handle = normalizeProfileHandle(handleRaw);
    const snapshot = handle
      ? await this.guardStore(() => this.deps.store.findByHandle(handle))
      : undefined;
    if (!snapshot) throw new ProfileError("PROFILE_NOT_FOUND");
    const profile = this.effective(snapshot);
    const audit: ProfileAuditRecord = {
      id: this.newId(),
      accountId: snapshot.account.id,
      actorAccountId: actor,
      event: "profile.admin_viewed",
      changedFields: [],
      versionBefore: snapshot.profile?.version ?? null,
      versionAfter: snapshot.profile?.version ?? null,
      createdAt: this.now().toISOString(),
    };
    try {
      await this.deps.store.appendAudit(audit);
    } catch (error) {
      if (error instanceof ProfileError) throw error;
      throw new ProfileError("PROFILE_FAILED");
    }
    await this.notify(audit);
    if (snapshot.account.status === "closed") {
      return {
        handle: snapshot.account.handle,
        status: snapshot.account.status,
        verificationLevel: snapshot.account.verificationLevel,
        displayName: null,
        bio: null,
        locale: null,
        visibility: null,
        version: null,
        updatedAt: null,
        tombstone: true,
        canEdit: false,
      };
    }
    return {
      handle: snapshot.account.handle,
      status: snapshot.account.status,
      verificationLevel: snapshot.account.verificationLevel,
      displayName: profile.displayName,
      bio: profile.bio,
      locale: profile.locale,
      visibility: {
        bio: profile.bioVisibility,
        locale: profile.localeVisibility,
        avatar: profile.avatarVisibility,
      },
      version: profile.version,
      updatedAt: snapshot.profile ? profile.updatedAt : null,
      tombstone: false,
      canEdit: false,
    };
  }

  private async notify(event: ProfileAuditRecord): Promise<boolean> {
    if (!this.deps.onProfileEvent) return true;
    try {
      await this.deps.onProfileEvent(event);
      return true;
    } catch {
      return false;
    }
  }

  async updateOwnProfile(
    actorRaw: unknown,
    patchRaw: unknown,
  ): Promise<ProfileUpdateResult> {
    const actor = validateActorAccountId(actorRaw);
    const patch = validateProfilePatch(patchRaw);
    try {
      this.deps.killSwitch?.assertEnabled("module");
    } catch (error) {
      if ((error as { code?: unknown })?.code === "MODULE_DISABLED") {
        throw new ProfileError("MODULE_DISABLED");
      }
      throw error;
    }
    const now = this.now();
    const reserved = await this.guardStore(() => this.deps.store.reserveAttempt(
      actor,
      this.config.maxUpdateAttemptsPerWindow,
      now.getTime() - this.config.updateAttemptWindowMs,
      now.getTime(),
    ));
    if (!reserved) throw new ProfileError("PROFILE_RATE_LIMITED");
    const snapshot = await this.ownSnapshot(actor);
    const current = this.effective(snapshot);
    if (patch.expectedVersion !== current.version) {
      throw new ProfileError("PROFILE_VERSION_CONFLICT", {
        currentVersion: current.version,
      });
    }
    const next: ProfileRecord = { ...current };
    const changedFields: string[] = [];
    const apply = <K extends keyof ProfileRecord>(
      field: K,
      value: ProfileRecord[K] | undefined,
      name: string,
    ): void => {
      if (value !== undefined && value !== current[field]) {
        next[field] = value;
        changedFields.push(name);
      }
    };
    apply("displayName", patch.displayName, "displayName");
    apply("bio", patch.bio, "bio");
    apply("locale", patch.locale, "locale");
    apply("bioVisibility", patch.bioVisibility, "bioVisibility");
    apply("localeVisibility", patch.localeVisibility, "localeVisibility");
    apply("avatarVisibility", patch.avatarVisibility, "avatarVisibility");

    if (changedFields.length === 0) {
      return {
        ...(await this.ownerView(snapshot)),
        changedFields: [],
        auditHookDelivered: true,
      };
    }

    const nameChanged = changedFields.includes("displayName");
    // The first profile row's name is creation, not a change.
    const countsAsNameChange = nameChanged && snapshot.profile !== null;
    if (countsAsNameChange) {
      const summary = this.nameChangeSummary(snapshot);
      if (summary.remaining <= 0) {
        throw new ProfileError("PROFILE_NAME_CHANGE_LIMITED", {
          nextAllowedAt: summary.nextAllowedAt,
        });
      }
    }
    next.version = current.version + 1;
    next.updatedAt = now.toISOString();
    const audit: ProfileAuditRecord = {
      id: this.newId(),
      accountId: actor,
      actorAccountId: actor,
      event: "profile.updated",
      changedFields: [...changedFields],
      versionBefore: current.version,
      versionAfter: next.version,
      createdAt: now.toISOString(),
    };
    let committed: ProfileSnapshot;
    try {
      committed = await this.deps.store.commitUpdate({
        accountId: actor,
        expectedVersion: patch.expectedVersion,
        next,
        changedFields,
        nameChange: countsAsNameChange
          ? { id: this.newId(), at: now.toISOString() }
          : null,
        nameLimit: {
          max: this.config.maxNameChangesPerWindow,
          sinceMs: now.getTime() - this.config.nameChangeWindowMs,
        },
        audit,
      });
    } catch (error) {
      if (error instanceof ProfileError) throw error;
      throw new ProfileError("PROFILE_FAILED");
    }
    const delivered = await this.notify(audit);
    return {
      ...(await this.ownerView(committed)),
      changedFields,
      auditHookDelivered: delivered,
    };
  }
}
