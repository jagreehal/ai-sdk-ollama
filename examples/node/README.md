# AI SDK Ollama Provider Examples

This directory contains examples demonstrating various features of the ai-sdk-ollama provider for the AI SDK.

## Prerequisites

1. Install Ollama from [ollama.com](https://ollama.com)
2. Start Ollama: `ollama serve`
3. Pull required models:
   ```bash
   ollama pull llama3.2
   ollama pull phi4-mini
   ollama pull qwen2.5-coder
   ollama pull nomic-embed-text
   # For reasoning examples:
   ollama pull deepseek-r1:7b
   # For gpt-oss:20b
   ollama pull gpt-oss:20b
   ```

## Running Examples

```bash
# From repo root
pnpm install

# Run any example from this directory
cd examples/node
npx tsx src/[example-name].ts
```

## 🆕 **AI SDK v7 Features**

These examples showcase new functions introduced in AI SDK v7, running against Ollama.

### **mcp-apps-example.ts** - MCP Apps Host Flow

Demonstrates the MCP Apps host pattern: connect with `mcpAppClientCapabilities`,
split tools by visibility (`splitMCPAppTools`), pass only model-visible tools to
`generateText`, read a `ui://` HTML resource, fingerprint it, and simulate the
iframe proxy (allow app-visible tool, deny others).

```bash
npx tsx src/mcp-apps-example.ts
```

### **agent-tool-loop-example.ts** - ToolLoopAgent + isStepCount

The new `ToolLoopAgent` class bundles a model, instructions, tools, and a stop
condition into a reusable agent that runs the tool-calling loop for you.
Uses `isStepCount(n)` (the renamed `stepCountIs`) as the stop condition.

```bash
npx tsx src/agent-tool-loop-example.ts
```

### **tool-approval-example.ts** - Tool Approval (human-in-the-loop)

v7 replaces per-tool `needsApproval` with a `toolApproval` policy on
`generateText` / `streamText` / `ToolLoopAgent`. The policy can auto-approve,
auto-deny (`{ type: 'denied', reason }`), or route to a human (`'user-approval'`),
which you answer with a `ToolApprovalResponse`.

```bash
npx tsx src/tool-approval-example.ts
```

### **rerank-example.ts** - rerank

The new `rerank` core function reorders documents by relevance to a query.
Uses `ollama.embeddingReranking(...)` as the `RerankingModel`.

```bash
npx tsx src/rerank-example.ts
```

### **decide-example.ts** - Decision models

Routes support tickets with `experimental_decide` and a local decision model.
Uses `ollama.decisionModel('nimble')` and needs Ollama 0.35 or later.

```bash
ollama pull nimble
npx tsx src/decide-example.ts
```

### **reasoning-effort-example.ts** - Per-call reasoning effort

v7 adds a standard `reasoning` option (`'none'` | `'low'` | `'medium'` | `'high'` | …)
to `generateText` / `streamText` / `ToolLoopAgent`. This provider maps it onto
Ollama's `think` parameter, so reasoning effort can be set per request without
changing the model's `think` setting. Needs a reasoning model (e.g. `qwen3.5`).

```bash
npx tsx src/reasoning-effort-example.ts
```

### **reasoning-returned-thinking-example.ts** - Returned thinking

Some models return `message.thinking` even when `think` is not set. This example
compares `think` omitted, `true`, and `false` on `granite4.2:3b`, showing that
returned thinking is surfaced as reasoning while `think` still controls
generation. Needs `ollama pull granite4.2:3b`.

```bash
npx tsx src/reasoning-returned-thinking-example.ts
```

## 🎯 **Essential Examples (Start Here)**

### **basic-chat.ts** - Quick Start

This example demonstrates the essential features to get you started quickly

- Basic text generation
- Streaming responses
- Embeddings generation
- Custom model settings

```bash
npx tsx src/basic-chat.ts
```

### **dual-parameter-example.ts** - Key Feature Demo

This example explains the unique dual parameter architecture

- AI SDK standard parameters (cross-provider compatible)
- Native Ollama options (advanced control)
- Hybrid approach combining both
- Future compatibility demonstration

```bash
npx tsx src/dual-parameter-example.ts
```

## 🔧 **Advanced Features**

### **simple-tool-test.ts** - Tool Integration

This example demonstrates tool calling with Ollama models

- Single tool usage (weather lookup)
- The same prompt on `llama3.2` and `gpt-oss:20b`
- Type-safe tool definition with a Zod schema

```bash
npx tsx src/simple-tool-test.ts
```

### **test-enhanced-structured-output.ts** - Advanced Tool + Structured Output

This example demonstrates the `enableToolsWithStructuredOutput` feature

- Standard behavior: tools bypassed when using output
- Enhanced behavior: tools called AND structured output generated
- Comparison between standard and enhanced modes
- Real data from tools used in structured output

```bash
npx tsx src/test-enhanced-structured-output.ts
```

### **image-handling-example.ts** - Image Processing

This example demonstrates image handling capabilities with the AI SDK

- Images from URLs
- Base64 encoded images
- Multiple images in one prompt
- Image-only prompts
- Streaming with images
- Mixed content types (text + image + text)

```bash
npx tsx src/image-handling-example.ts
```

### **image-generation-example.ts** - Image Generation (Experimental)

This example uses the AI SDK's `generateImage()` with the Ollama provider's image model (`ollama.imageModel()`).

- Uses `generateImage({ model: ollama.imageModel('x/z-image-turbo'), prompt })` (AI SDK way)
- Optional `size`, `aspectRatio`, `seed`, `providerOptions.ollama` (e.g. steps, negative_prompt)
- Saves images to `output/`

**Prerequisites**: `ollama pull x/z-image-turbo`. Image generation is experimental (macOS first).

```bash
npx tsx src/image-generation-example.ts
npx tsx src/image-generation-example.ts "Your prompt here"
```

### **streaming-simple-test.ts** - Streaming Basics

This example covers streaming fundamentals for real-time applications

- Basic text streaming
- Real-time display techniques
- Multi-model streaming
- Performance optimization

```bash
npx tsx src/streaming-simple-test.ts
```

### **streaming-comprehensive.ts** - Advanced Streaming

This example shows comprehensive streaming with all available features

- Streaming with tool calls
- Event handling and metadata
- Abort control
- Object streaming (JSON)

```bash
npx tsx src/streaming-comprehensive.ts
```

### **reasoning-example.ts** - Reasoning Support

This example demonstrates reasoning (chain-of-thought) capabilities with `gpt-oss:20b-cloud`

- Mathematical reasoning with verification
- Logic puzzles with step-by-step deduction
- Code verification and analysis
- Comparison with reasoning disabled
- Prints `finalStep.reasoningText` alongside the answer

**Required model**: `gpt-oss:20b-cloud` (an Ollama cloud model; run `ollama signin` first)

```bash
npx tsx src/reasoning-example.ts
```

### **reasoning-example-simple.ts** - Simple Reasoning Demo

A simplified example focusing on the core reasoning feature

- Basic mathematical reasoning
- Clear comparison between reasoning enabled/disabled
- Minimal setup for quick testing

```bash
npx tsx src/reasoning-example-simple.ts
```

## 🔍 **Specialized Examples**

### **embedding-example.ts** - Vector Embeddings

This example shows how to generate embeddings for semantic search

- Single text embedding
- Multiple embeddings with batch processing
- Dimension verification

```bash
npx tsx src/embedding-example.ts
```

### **existing-client-example.ts** - Using Existing Ollama Client

This example demonstrates how to use an existing Ollama client instance with the AI SDK provider

- Creating an existing Ollama client with custom configuration
- Passing the client to createOllama
- Using both raw client methods and AI SDK operations
- Model listing and information retrieval

```bash
npx tsx src/existing-client-example.ts
```

## 🌐 **Web Search Examples**

### **web-search-ai-sdk-ollama.ts** - AI SDK Web Search Integration

This example demonstrates how to use Ollama's web search capabilities with the AI SDK

- Basic web search for current information
- Fetching a specific URL
- Combining web search and web fetch
- Streaming with web search
- Error handling and fallback behavior
- Tool integration with AI SDK

**Prerequisites**: Set `OLLAMA_API_KEY` environment variable

```bash
npx tsx src/web-search-ai-sdk-ollama.ts [basic|fetch|combined|streaming|error]
```

**Note**: Web search examples require an Ollama API key. Get yours from [ollama.com/settings/keys](https://ollama.com/settings/keys)

## Key Features Demonstrated

### Dual Parameter Support

The provider supports parameters in two ways:

1. **AI SDK Standard Parameters** - For cross-provider compatibility:

   ```typescript
   generateText({
     model: ollama('llama3.2'),
     temperature: 0.8,
     maxOutputTokens: 100,
     topP: 0.9,
   });
   ```

2. **Native Ollama Options** - For advanced control:

   ```typescript
   generateText({
     model: ollama('llama3.2', {
       options: {
         mirostat: 2,
         repeat_penalty: 1.1,
       },
     }),
   });
   ```

### Future Compatibility

All Ollama options are passed directly to the official library, ensuring new features work immediately without provider updates.

## Troubleshooting

### Models Not Found

If you get a "model not found" error, pull the model first:

```bash
ollama pull [model-name]
```

### Connection Errors

Ensure Ollama is running:

```bash
ollama serve
```

### Port Conflicts

If port 11434 is in use, set a custom URL:

```typescript
import { createOllama } from 'ai-sdk-ollama';

const ollama = createOllama({
  baseURL: 'http://localhost:11435',
});
```

## Additional Resources

- [Ollama Documentation](https://github.com/ollama/ollama)
- [Vercel AI SDK Documentation](https://sdk.vercel.ai/docs)
- [Main README](../../README.md)
