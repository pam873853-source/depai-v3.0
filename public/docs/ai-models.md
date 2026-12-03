# AI Model Configuration

Supported provider types: OpenCode, OpenRouter, OpenAI, Anthropic Claude, Google Gemini (OpenAI-compatible endpoint), DeepSeek, Qwen (DashScope), Mistral, Groq (Llama), Together AI, and any **custom OpenAI-compatible endpoint**.

## Adding keys
**API Connections → Connect**. Keys are encrypted with AES-256-GCM (`ENCRYPTION_KEY`) before being stored in `api_credentials`; only the last 4 characters are ever returned to the browser.

## Model list
**AI Models → Refresh models** calls each connected provider's model-list endpoint (`/models`, Anthropic `/v1/models`, OpenCode `/config/providers`) and stores results in `ai_models`. The selector shows provider, name, model ID, connection status, context window, tool-calling and vision support. Models of providers without a working credential are hidden from the selector (visible in *AI Models* only with "Include not-connected providers").

## Favourites, recent, default
Star a model to pin it; recently used models are tracked automatically; **Set default** selects it for new chats (otherwise Auto routing).

## Custom model ID
If a provider has a model that is not in its list, use **Custom model ID**. Calls to an invalid ID fail with the provider's error message and a fallback choice.

## Smart routing
In Auto mode DEPAI scores connected models by task type (coding, debug, planning, general), tool-calling need, context window, speed/reasoning hints and your favourites, then shows the selected model and the reason in the chat.
