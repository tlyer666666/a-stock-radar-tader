"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createAiProfileStore } = require("./ai-profile-store.cjs");

test("M5: rejects mixed mask keys and mask-only keys on new profiles while preserving saved keys on existing profile edits", () => {
  let stored = null;
  const store = createAiProfileStore({
    read: () => stored,
    write: (next) => { stored = structuredClone(next); return stored; },
    encrypt: (value) => `safe:${value}`,
    decrypt: (value) => String(value).replace(/^safe:/, "")
  });

  // 1) New profile with mixed mask key is rejected
  assert.throws(
    () => store.save({
      name: "混入掩码",
      baseUrl: "https://api.example.com/v1",
      model: "model-a",
      apiKey: "••••••••sk-123"
    }),
    (error) => error?.code === "INVALID_AI_PROFILE"
      && error?.field === "apiKey"
      && error?.message === "请清空掩码后完整输入新 API Key"
  );

  // 2) New profile with mask-only key is rejected
  assert.throws(
    () => store.save({
      name: "纯掩码新建",
      baseUrl: "https://api.example.com/v1",
      model: "model-a",
      apiKey: "••••••••"
    }),
    (error) => error?.code === "INVALID_AI_PROFILE"
      && error?.field === "apiKey"
      && error?.message === "请清空掩码后完整输入新 API Key"
  );
  assert.equal(stored, null);

  // 3) New profile with real key succeeds
  const created = store.save({
    name: "主模型",
    baseUrl: "https://api.example.com/v1",
    model: "model-v1",
    apiKey: "sk-real-secret"
  }).saved;
  assert.equal(created.hasKey, true);
  assert.equal(store.resolve(created.id).apiKey, "sk-real-secret");

  // 4) Editing existing profile with mixed mask key is rejected without clobbering saved key
  assert.throws(
    () => store.save({
      id: created.id,
      name: "主模型",
      baseUrl: "https://api.example.com/v1",
      model: "model-v2",
      apiKey: "••••••••sk-123"
    }),
    (error) => error?.code === "INVALID_AI_PROFILE"
      && error?.field === "apiKey"
      && error?.message === "请清空掩码后完整输入新 API Key"
  );
  assert.equal(store.resolve(created.id).apiKey, "sk-real-secret");
  assert.equal(store.resolve(created.id).model, "model-v1");

  // 5) Editing existing profile with exact mask preserves saved key
  const edited = store.save({
    id: created.id,
    name: "主模型",
    baseUrl: "https://api.example.com/v1",
    model: "model-v2",
    apiKey: "••••••••••••"
  }).saved;
  assert.equal(edited.hasKey, true);
  assert.equal(store.resolve(created.id).model, "model-v2");
  assert.equal(store.resolve(created.id).apiKey, "sk-real-secret");

  // 6) New keyless profile (e.g. local Ollama) with empty/omitted apiKey still succeeds
  const local = store.save({
    name: "本机模型",
    baseUrl: "http://localhost:11434/v1",
    model: "qwen2.5",
    apiKey: ""
  }).saved;
  assert.equal(local.hasKey, false);
  assert.equal(store.resolve(local.id).apiKey, "");

  // 7) Query-string / hash embedded secrets in baseUrl are stripped before persistence
  const cleaned = store.save({
    name: "网关脱敏",
    baseUrl: "https://gateway.example.com/v1?api_key=sk-embedded-secret&token=xyz#frag",
    model: "gpt-test",
    apiKey: "sk-header-key"
  }).saved;
  assert.equal(cleaned.baseUrl, "https://gateway.example.com/v1");
  assert.equal(JSON.stringify(stored).includes("sk-embedded-secret"), false);
});
