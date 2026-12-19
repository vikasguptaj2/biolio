import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  BIO_MEDIA_PURPOSES,
  INSTADM_MEDIA_PURPOSES,
  cloudinaryAssetPublicId,
  cloudinaryWorkspaceFolder,
  isBioMediaPurpose,
  isInstadmMediaPurpose,
} from "../lib/server/media/cloudinary.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

test("Stage 9.8 enforces strict purpose taxonomy & /instadm/ folder isolation without altering Bio paths", () => {
  assert.deepEqual(BIO_MEDIA_PURPOSES, [
    "avatar",
    "cover",
    "gallery",
    "blog_cover",
    "collab_logo",
  ]);
  assert.deepEqual(INSTADM_MEDIA_PURPOSES, [
    "instadm_card",
    "instadm_attachment",
  ]);

  assert.equal(isBioMediaPurpose("gallery"), true);
  assert.equal(isBioMediaPurpose("instadm_card"), false);
  assert.equal(isInstadmMediaPurpose("instadm_card"), true);
  assert.equal(isInstadmMediaPurpose("gallery"), false);

  const ws = "11111111-1111-4111-8111-111111111111";
  const assetId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

  // BioLink folders stay completely unchanged
  assert.equal(
    cloudinaryWorkspaceFolder(ws, "gallery", {}),
    `biolio/workspaces/${ws}/gallery`
  );
  assert.equal(
    cloudinaryAssetPublicId(ws, "avatar", assetId, {}),
    `biolio/workspaces/${ws}/avatar/asset_aaaaaaaabbbb4ccc8dddeeeeeeeeeeee`
  );

  // InstaDM uploads use isolated /instadm/<purpose> subspace
  assert.equal(
    cloudinaryWorkspaceFolder(ws, "instadm_card", {}),
    `biolio/workspaces/${ws}/instadm/instadm_card`
  );
  assert.equal(
    cloudinaryAssetPublicId(ws, "instadm_attachment", assetId, {}),
    `biolio/workspaces/${ws}/instadm/instadm_attachment/asset_aaaaaaaabbbb4ccc8dddeeeeeeeeeeee`
  );
});

test("Stage 9.8 Bio media library excludes instadm purposes while InstaDM routes & runner enforce isolation", () => {
  const libSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/media/library.ts"),
    "utf8"
  );
  assert.match(libSrc, /BIO_MEDIA_PURPOSES/);
  assert.match(libSrc, /\.in\("purpose",\s*\[\.\.\.BIO_MEDIA_PURPOSES\]\)/);

  const bioSignSrc = fs.readFileSync(
    path.join(WEB_ROOT, "app/api/media/cloudinary/sign/route.ts"),
    "utf8"
  );
  assert.match(bioSignSrc, /module:\s*"bio"/);

  const igSignSrc = fs.readFileSync(
    path.join(WEB_ROOT, "app/api/instadm/media/sign/route.ts"),
    "utf8"
  );
  assert.match(igSignSrc, /requireInstadmWorkspaceAccess/);
  assert.match(igSignSrc, /automations\.write/);
  assert.match(igSignSrc, /isInstadmMediaPurpose/);
  assert.match(igSignSrc, /instadm_reserve_media_upload/);

  const igFinalizeSrc = fs.readFileSync(
    path.join(WEB_ROOT, "app/api/instadm/media/finalize/route.ts"),
    "utf8"
  );
  assert.match(igFinalizeSrc, /requireInstadmWorkspaceAccess/);
  assert.match(igFinalizeSrc, /instadm_media_upload_intents/);
  assert.match(igFinalizeSrc, /instadm_finalize_media_upload/);

  const runnerSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/maintenance/runner.ts"),
    "utf8"
  );
  assert.match(runnerSrc, /instadm_claim_stale_media_upload_intents/);
  assert.match(runnerSrc, /purgeExpiredUploadIntentsBatch/);
});
