import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_CLOUDINARY_CLOUD_NAME,
  DEFAULT_CLOUDINARY_SIGN_ENDPOINT,
  VERCEL_CLOUDINARY_SIGN_ENDPOINT,
  cloudinaryUploadUrl,
  normalizeEnvValue,
  normalizeSignEndpoint,
  resolveCloudinaryConfig,
  resolveSignEndpoints,
} from "../src/lib/cloudinaryConfig.js";

test("dashboard copy/paste accidents are normalised away", () => {
  assert.equal(normalizeEnvValue("  hpxm6znp\n"), "hpxm6znp");
  assert.equal(normalizeEnvValue('"hpxm6znp"'), "hpxm6znp");
  assert.equal(normalizeEnvValue("'hpxm6znp'"), "hpxm6znp");
  assert.equal(normalizeEnvValue(undefined), "");
  assert.equal(normalizeEnvValue(null), "");
  assert.equal(
    normalizeSignEndpoint("https://us-central1-cmt-97eeb.cloudfunctions.net/cmtCloudinarySign/"),
    "https://us-central1-cmt-97eeb.cloudfunctions.net/cmtCloudinarySign",
  );
  assert.equal(normalizeSignEndpoint('"/api/cloudinary-sign/"'), "/api/cloudinary-sign");
});

test("public Cloudinary defaults apply when Vercel variables are missing or empty", () => {
  // Regression: the Firebase web config ships fallbacks, but Cloudinary did
  // not — builds made before the Vercel variables were added (or with them
  // set for the wrong environment) failed every upload. These two values
  // are public, exactly like the Firebase config.
  const config = resolveCloudinaryConfig({});
  assert.equal(config.cloudName, DEFAULT_CLOUDINARY_CLOUD_NAME);
  assert.deepEqual(config.signEndpoints, [
    VERCEL_CLOUDINARY_SIGN_ENDPOINT,
    DEFAULT_CLOUDINARY_SIGN_ENDPOINT,
  ]);

  const blank = resolveCloudinaryConfig({
    VITE_CLOUDINARY_CLOUD_NAME: "  ",
    VITE_CLOUDINARY_SIGN_ENDPOINT: "",
  });
  assert.equal(blank.cloudName, DEFAULT_CLOUDINARY_CLOUD_NAME);
  assert.deepEqual(blank.signEndpoints, config.signEndpoints);
});

test("explicit Vercel sign endpoint is first, with the other signer as fallback", () => {
  const endpoints = resolveSignEndpoints({
    VITE_CLOUDINARY_SIGN_ENDPOINT: `${DEFAULT_CLOUDINARY_SIGN_ENDPOINT}/`,
  });
  assert.deepEqual(endpoints, [DEFAULT_CLOUDINARY_SIGN_ENDPOINT, VERCEL_CLOUDINARY_SIGN_ENDPOINT]);

  // A same-origin endpoint configured explicitly keeps its relative form.
  assert.deepEqual(
    resolveSignEndpoints({ VITE_CLOUDINARY_SIGN_ENDPOINT: "/api/cloudinary-sign" }),
    [VERCEL_CLOUDINARY_SIGN_ENDPOINT, DEFAULT_CLOUDINARY_SIGN_ENDPOINT],
  );
});

test("the signed CMT preset is never treated as an unsigned preset", () => {
  // VITE_CLOUDINARY_UPLOAD_PRESET=CMT is the most likely Vercel setting:
  // CMT is a *signed* preset, so sending it unsigned makes Cloudinary
  // reject every upload. Signed flows get the preset name from the signer.
  const signed = resolveCloudinaryConfig({ VITE_CLOUDINARY_UPLOAD_PRESET: "CMT" });
  assert.equal(signed.unsignedPreset, "");
  assert.equal(signed.configuredUploadPreset, "CMT");

  const unsigned = resolveCloudinaryConfig({ VITE_CLOUDINARY_UPLOAD_PRESET: " cmt_unsigned_preset " });
  assert.equal(unsigned.unsignedPreset, "cmt_unsigned_preset");
});

test("explicit cloud name and upload URL are honoured", () => {
  const config = resolveCloudinaryConfig({ VITE_CLOUDINARY_CLOUD_NAME: "mycloud" });
  assert.equal(config.cloudName, "mycloud");
  assert.equal(
    cloudinaryUploadUrl(config.cloudName, "image"),
    "https://api.cloudinary.com/v1_1/mycloud/image/upload",
  );
});
