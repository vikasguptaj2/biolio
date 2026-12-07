import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");

function listRouteFiles(directory) {
  return fs.readdirSync(path.join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const relativePath = path.join(directory, entry.name);
    if (entry.isDirectory()) return listRouteFiles(relativePath);
    return entry.isFile() && entry.name === "route.ts" ? [relativePath] : [];
  });
}

test("Phase 4: every admin API route uses an isolated admin session or permission guard", () => {
  const routeFiles = listRouteFiles("app/api/admin");
  assert.ok(routeFiles.length >= 10, "Expected the admin API route inventory to be present");

  for (const routeFile of routeFiles) {
    const source = read(routeFile);
    assert.match(
      source,
      /requireAdminPermission\(|getVerifiedAdminSession\(|verifyAdminCredentials\(/,
      `${routeFile} must authenticate an isolated administrator and authorize its operation`
    );
  }
});

test("Phase 4: Cloudinary signing and finalization remain image-only and workspace-bound", () => {
  const sign = read("app/api/media/cloudinary/sign/route.ts");
  const finalize = read("app/api/media/cloudinary/finalize/route.ts");

  assert.match(sign, /verifySameOrigin\(request\)/);
  assert.match(sign, /requireWorkspaceAccess\(\{ minRole: "editor", module: "bio" \}\)/);
  assert.match(sign, /resourceType !== "image"/);
  assert.match(sign, /allowed_formats=/);
  assert.match(sign, /MAX_BYTES/);
  assert.match(sign, /biolio\/workspaces\/\$\{access\.workspaceId\}\/\$\{purpose\}/);

  assert.match(finalize, /requireWorkspaceAccess\(\{ minRole: "editor", module: "bio" \}\)/);
  assert.match(finalize, /expectedFolder/);
  assert.match(finalize, /api\.cloudinary\.com/);
  assert.match(finalize, /resource\.resource_type !== resourceType/);
  assert.match(finalize, /IMAGE_FORMATS/);
  assert.match(finalize, /bytes > MAX_BYTES/);
  assert.match(finalize, /workspace_id:\s*access\.workspaceId|p_workspace_id:\s*access\.workspaceId/);
  assert.match(finalize, /uploaded_by:\s*access\.userId|p_actor_id:\s*access\.userId/);
});

test("Phase 4: Razorpay webhook verifies the raw payload and deduplicates provider events", () => {
  const route = read("app/api/webhooks/razorpay/route.ts");
  const schema = read("supabase/migrations/002_v6_tables_and_composite_constraints.sql");

  assert.match(route, /readBoundedRawBody/);
  assert.match(route, /createHmac\("sha256"/);
  assert.match(route, /safeEqualHex\(signature, expectedSignature\)/);
  assert.match(route, /processing_status/);
  assert.match(route, /duplicate: true/);
  assert.match(route, /process_razorpay_payment/);
  assert.match(route, /process_razorpay_refund/);
  assert.match(schema, /UNIQUE \(provider, provider_event_id\)/);
});

test("Phase 4: CI pins third-party actions and runs the production quality gates", () => {
  const workflow = read(".github/workflows/ci.yml");

  for (const action of ["actions/checkout", "actions/setup-node", "pnpm/action-setup"]) {
    assert.match(workflow, new RegExp(`${action.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\$&")}@[a-f0-9]{40}`));
  }
  for (const command of ["pnpm audit --prod --audit-level high", "pnpm lint", "pnpm typecheck", "pnpm test", "pnpm build"]) {
    assert.ok(workflow.includes(command), `CI must run ${command}`);
  }
  assert.match(workflow, /permissions:\s*\n\s+contents: read/);
});

test("Phase 4: repeatable RLS fixture covers all creator-owned Bio and billing data surfaces", () => {
  const sql = read("supabase/tests/phase4_rls_isolation.sql");

  for (const table of [
    "workspaces", "workspace_members", "user_profiles", "bio_profiles", "media_assets",
    "bio_links", "bio_gallery_items", "bio_collaborations", "bio_blog_posts",
    "bio_contact_submissions", "analytics_events", "subscriptions", "payments", "checkout_sessions",
  ]) {
    assert.match(sql, new RegExp(`public\\.${table}\\b`), `${table} must be included in the RLS fixture`);
  }
  assert.match(sql, /SET LOCAL ROLE authenticated/);
  assert.match(sql, /ROLLBACK;/);
});
