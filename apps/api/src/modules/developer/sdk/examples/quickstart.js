// উদাহরণ প্রকল্প (ধাপ ৫৬২): অনুকরণ-পরিবহনে চলে, আসল চাবি নেই।
// আসল ব্যবহারে চাবি পরিবেশ থেকে আসবে, কোডে কখনো বসানো হবে না।
import { createSdkClient, createMockTransport } from "../client.js";

export async function runQuickstart() {
  const transport = createMockTransport({
    "GET /api/developer/sdk/whoami": {
      json: { developerId: "dev-example", tenantId: "tenant-example",
        scopes: ["identity.read"], sdkVersion: "1.0.0" } },
  });
  const client = createSdkClient({
    baseUrl: "https://api.example.invalid",
    apiKey: "main_sdk_example-only-not-a-real-key",
    tenantId: "tenant-example", transport });
  const me = await client.whoami();
  return { mock: true, me, calls: transport.calls.length };
}
