# Model setup and selection

## Enable a model

In Admin, check **Settings → Organization AI Setup & BYOK** where available. Use the [organization setup guide](../tech/AI-API-Setup-Redesign.md) to identify the credential mode and capability binding first. The [registry](../../src/lib/provider-registry.ts) includes services for OCR, search and reranking as well as language models. Only an active chat model on an enabled route can appear in the Chat picker.

| Route | Typical providers | Setting |
| --- | --- | --- |
| 2 · Direct | OpenAI, Anthropic, Gemini, Mistral, DeepSeek, Moonshot | `route2Enabled` |
| 3 · Local | Ollama | `route3Enabled` |
| 5 · Gateway | Fireworks AI, Ollama Cloud | `route5Enabled` |

1. Configure and verify the provider in the intended organization. For BYOK, supply that organization's credential for the capability. Keep the key on the server. The standard stack has no LiteLLM service.
2. Enable the appropriate route and activate a model in the catalog. Check its identifier, context limit, tool calling and vision metadata. Choose a default if required by your workflow.
3. Reload Chat. Inspect `GET /api/models` in the signed-in session. Send one short message, then try a representative upload or tool. Verify the selected model and organization in usage records. Test any separate embedding, transcription and image services independently.

## Understand Auto

[Thread selection](../../src/lib/chat-models.ts) preserves an explicit choice, including **Auto**. Otherwise it uses an eligible global default. If no default is available and the catalog is nonempty, it offers Auto. A disabled explicit override remains visible for correction. With no eligible models, sending is blocked.

The [selector](../../src/lib/auto-model-selector.ts) evaluates the request using model capabilities, context, tools and score inputs such as quality, cost and latency. A per-request choice does not replace the saved Auto preference. For strict selected sources, choose a compatible named model. The [catalog response](../../src/app/api/models/route.ts) includes `strictSourceCompatible`.

Fallback handles eligible failures under [the fallback policy](../../src/lib/llm-fallback-policy.ts). Check enabled routes, model health, required capabilities and credentials before adding retries. Do not replay a partly streamed answer or repeat a tool action without checking its outcome. Agent Bots and autonomous roles can have their own bindings.

## Local-only deployment

Configure `OLLAMA_API_BASE` for the host that runs the app. In Compose, use the Ollama service name. Provision model weights, local embedding and reranking assets, converter images and browser dependencies before disconnecting. Enable Route 3 and disable cloud routes for local-only chat.

Review OCR, speech, web search, connectors, remote browser access, hosted metrics and generation tools separately. Disable external dependencies, restrict egress and test cold startup, retrieval and a representative task with the external network unavailable. A local chat route alone cannot guarantee offline operation.

## Add a provider or model

For another model on a supported provider, try catalog discovery first. Check its route with [the route predicates](../../src/lib/llm-fallback.ts). For a new provider, update the registry and connection mode, credential verification, [client factory](../../src/lib/provider-client-factory.ts), [adapters](../../src/lib/llm/providers/), model metadata and capability resolution. Cover streaming, tool arguments, usage, failed verification, disabled routes and missing BYOK credentials.

Run the focused checks from the repository root.

```sh
npx tsx --test src/lib/provider-registry.test.ts src/lib/capability-resolver.test.ts src/lib/llm-fallback.test.ts src/lib/byok-isolation.test.ts
npx tsx scripts/test-chat-model-selection.cjs
```
