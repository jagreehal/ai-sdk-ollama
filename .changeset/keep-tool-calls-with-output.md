---
'ai-sdk-ollama': patch
---

Keep a tool call when `generateText` also has an `output` schema. It was dropped, and the result was made of default values.
