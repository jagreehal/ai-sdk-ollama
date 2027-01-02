---
'ai-sdk-ollama': patch
---

Respect `toolChoice`. With `'none'` no tools are sent, and with a named tool only that tool is sent, so the model cannot call another one.
