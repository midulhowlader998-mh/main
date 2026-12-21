import assert from "node:assert/strict";
import test from "node:test";
import { MemoryProfileStore } from "./memory-store.ts";
import {
  PROFILE_STRINGS,
  renderProfileCard,
  renderProfileEditForm,
} from "./screen.ts";
import { ProfileService } from "./service.ts";
import { initialsFor } from "./validation.ts";

async function views() {
  const store = new MemoryProfileStore({
    accounts: [
      { id: "acc_1", handle: "midul_h", status: "active", verificationLevel: "none" },
    ],
    profiles: [{
      accountId: "acc_1",
      displayName: "<script>alert(1)</script> মিদুল",
      bio: "<img src=x onerror=alert(1)>\nhttps://evil.example",
      locale: "bn",
      bioVisibility: "public",
      localeVisibility: "private",
      avatarVisibility: "public",
      version: 3,
      updatedAt: "2026-12-21T00:00:00.000Z",
      legacyAvatarUrl: null,
    }],
  });
  const service = new ProfileService({ store });
  return {
    own: await service.getOwnProfile("acc_1"),
    pub: await service.getProfileByHandle("midul_h"),
  };
}

test("bn/en string keys are in parity", () => {
  assert.deepEqual(
    Object.keys(PROFILE_STRINGS.bn).sort(),
    Object.keys(PROFILE_STRINGS.en).sort());
});

test("card escapes user text, bio is not a link, initials shown", async () => {
  const { pub } = await views();
  for (const locale of ["bn", "en"] as const) {
    const html = renderProfileCard(locale, pub);
    assert.ok(!html.includes("<script>alert(1)</script>"));
    assert.ok(!html.includes("<img src=x"));
    assert.ok(!html.includes('href="https://evil.example"'));
    assert.ok(html.includes("&lt;script&gt;"));
    assert.ok(html.includes("profile-initials"));
    // Another person's card carries no edit control.
    assert.ok(!html.includes("#/profile/edit"));
  }
});

test("own card and edit form: edit control, version, preview, limits", async () => {
  const { own } = await views();
  const card = renderProfileCard("bn", { ...own.publicPreview, canEdit: true });
  assert.ok(card.includes("#/profile/edit"));
  for (const locale of ["bn", "en"] as const) {
    const form = renderProfileEditForm(locale, own);
    assert.ok(form.includes('name="expectedVersion" value="3"'));
    assert.ok(form.includes('maxlength="80"'));
    assert.ok(form.includes('maxlength="500"'));
    assert.ok(form.includes('name="bioVisibility"'));
    assert.ok(form.includes(PROFILE_STRINGS[locale].preview));
    assert.ok(!form.includes("<script>alert(1)</script>"));
  }
  const conflict = renderProfileEditForm("bn", own, { conflict: true });
  assert.ok(conflict.includes(PROFILE_STRINGS.bn.conflict));
});

test("initials keep Bangla conjuncts whole", () => {
  assert.equal(initialsFor("ক্ষত্রিয় যুক্তাক্ষর", "x_h"), "ক্ষযু");
  assert.equal(initialsFor("Midul Howlader", "midul_h"), "MH");
  assert.equal(initialsFor("", "midul_h"), "M");
});
