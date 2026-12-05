---
'ai-sdk-ollama': minor
---

Add Ollama `think` levels, per-call keep-alive and field extraction.

- `providerOptions.ollama.think` takes `true`, `false`, `'low'`, `'medium'`, `'high'` or `'max'`, and wins over `reasoning` and the model's `think` setting.
- `reasoning: 'xhigh'` sends `think: 'max'`.
- `providerOptions.ollama.keepAlive` sets `keep_alive` for one call.
- `ollama.extractionModel()` supports `experimental_extract` from `ai` 7.1.
- Non-image files in user messages and tool results throw `UnsupportedFunctionalityError`, since Ollama chat reads images only.
- Dependencies updated.
