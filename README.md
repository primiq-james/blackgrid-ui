# BlackGrid UI

Standalone public-safe React front end for a private local AI chat surface.

BlackGrid is intentionally just the UI. It does not include private document
libraries, model files, evaluation outputs, or keys. In development it can talk
to a local Ollama server through the Vite dev proxy. In production it can post
chat requests to an API Gateway endpoint.

## Requirements

- Node.js 20+
- Local development: a local Ollama server listening on `127.0.0.1:11434`
- Production: an API Gateway chat endpoint

## Setup

```bash
npm install
cp .env.example .env
npm run dev
```

Open:

```text
http://127.0.0.1:5174
```

If port `5174` is already in use:

```bash
npx vite --host 0.0.0.0 --port 5175
```

## Configure The Backend

For local development, set the local model name in `.env`:

```bash
VITE_OLLAMA_MODEL=sovereign-forge
```

For production, point the UI at API Gateway:

```bash
VITE_CHAT_API_URL=https://abc123.execute-api.us-east-1.amazonaws.com/prod/chat
```

When `VITE_CHAT_API_URL` is set, the UI sends:

```json
{
  "question": "How do I build a log cabin?",
  "prompt": "Full prompt with local context",
  "messages": [{ "role": "user", "content": "..." }],
  "localSources": [{ "title": "Source title", "url": "/source.pdf" }]
}
```

The API can return any of these:

```json
{ "answer": "..." }
```

```json
{ "response": "..." }
```

Or a streaming text/event-stream or newline-delimited JSON response with
`token`, `delta`, `content`, `response`, or `answer` fields.

## Optional Local Docs

Private docs are not included in this repo. To enable retrieval, add a generated
manifest at:

```text
public/sovereign-docs/manifest.json
```

Expected shape:

```json
{
  "documents": [
    {
      "title": "Example guide",
      "path": "sovereign-docs/example.md",
      "content": "Plain text used for retrieval.",
      "images": [
        {
          "title": "Diagram",
          "url": "/sovereign-docs/images/diagram.png"
        }
      ]
    }
  ]
}
```

The app still works when no manifest is present.

## Build

```bash
npm run build
```
