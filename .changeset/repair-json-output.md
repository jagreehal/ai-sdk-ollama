---
'ai-sdk-ollama': patch
---

Repair more JSON replies in `generateText` and `generateObject`: objects and arrays with text around them, missing outer brackets, `#` comments, and output without a schema. Large numbers keep their digits. `maxRetries` is the total number of requests, `usage` counts all of them, and reliable tool calling does not repeat a tool call that has a result.
