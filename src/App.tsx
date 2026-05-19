import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";

type Role = "user" | "assistant";

type Source = {
  title: string;
  url: string;
};

type Message = {
  id: string;
  role: Role;
  content: string;
  createdAt: number;
  sources?: Source[];
  images?: Source[];
  confidence?: number;
};

type Conversation = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: Message[];
};

type KnowledgeDoc = {
  title?: string;
  content?: string;
  text?: string;
  path?: string;
  url?: string;
  category?: string;
  images?: Source[];
};

type RankedDoc = {
  doc: KnowledgeDoc;
  score: number;
  snippet: string;
};

const MODEL_NAME = import.meta.env.VITE_OLLAMA_MODEL || "sovereign-forge";
const CHAT_API_URL = import.meta.env.VITE_CHAT_API_URL?.trim() || "";
const STORAGE_KEY = "blackgrid.conversations.v1";
const ACTIVE_KEY = "blackgrid.activeConversationId.v1";

const QUICK_STARTS = [
  "How do I build a log cabin with local materials?",
  "How do I grow tomatoes in Arkansas heat and humidity?",
  "Build me a Texas food-sovereignty plan for 5 acres.",
  "Audit this off-grid power plan for single points of failure.",
  "What should I self-host first if I want maximum independence?",
];

const newId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

const createConversation = (): Conversation => ({
  id: newId(),
  title: "New chat",
  createdAt: Date.now(),
  updatedAt: Date.now(),
  messages: [
    {
      id: newId(),
      role: "assistant",
      content:
        "BlackGrid is ready. Ask for a plan, a build sequence, or an audit.",
      createdAt: Date.now(),
      confidence: 82,
    },
  ],
});

const loadConversations = () => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [createConversation()];
    const parsed = JSON.parse(raw) as Conversation[];
    return parsed.length ? parsed : [createConversation()];
  } catch {
    return [createConversation()];
  }
};

const textForDoc = (doc: KnowledgeDoc) => doc.content || doc.text || "";
const titleForDoc = (doc: KnowledgeDoc, index: number) =>
  doc.title || doc.path?.split("/").pop() || `Local doc ${index + 1}`;

const toPublicUrl = (path?: string) => {
  if (!path) return "";
  if (path.startsWith("http") || path.startsWith("/")) return path;
  return `/${path.replace(/^public\//, "")}`;
};

const tokenize = (input: string) =>
  Array.from(
    new Set(
      input
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, " ")
        .split(/\s+/)
        .filter((word) => word.length > 3),
    ),
  );

const rankDocs = (docs: KnowledgeDoc[], question: string) => {
  const terms = tokenize(question);
  if (!terms.length) return [];

  return docs
    .map((doc, index): RankedDoc => {
      const haystack = `${titleForDoc(doc, index)} ${textForDoc(doc)}`.toLowerCase();
      const score = terms.reduce(
        (total, term) => total + (haystack.includes(term) ? 1 : 0),
        0,
      );
      const body = textForDoc(doc).replace(/\s+/g, " ").trim();
      const firstHit = terms
        .map((term) => haystack.indexOf(term))
        .filter((position) => position >= 0)
        .sort((a, b) => a - b)[0];
      const start = Math.max(0, firstHit > 140 ? firstHit - 140 : 0);
      return {
        doc,
        score,
        snippet: body.slice(start, start + 700),
      };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4);
};

const confidenceFor = (matches: RankedDoc[], answerLength: number) => {
  if (!matches.length) return answerLength > 500 ? 62 : 54;
  const sourceBoost = Math.min(24, matches.length * 6);
  const scoreBoost = Math.min(16, matches[0].score * 3);
  return Math.min(94, 58 + sourceBoost + scoreBoost);
};

const buildPrompt = (question: string, matches: RankedDoc[]) => {
  const docsBlock = matches.length
    ? matches
        .map((match, index) => {
          const title = titleForDoc(match.doc, index);
          return `SOURCE ${index + 1}: ${title}\n${match.snippet}`;
        })
        .join("\n\n")
    : "No local documents matched. Say that briefly if the answer needs sources.";

  return `You are BlackGrid, a private local systems assistant.

Answer style:
- Be concise and practical.
- For build, repair, farming, infrastructure, or long complicated answers, use numbered headings exactly like:
Step 1:
- ...
Step 2:
- ...
Step 3:
- ...
- Prefer 5 to 8 steps unless the user asks for depth.
- Tell the user they can ask for more detail on any specific step.
- Use grounded claims from the provided local docs when they exist.
- If docs are weak or missing, say so directly.
- End with a short Sources section using the source titles you actually used.
- Do not mention Ollama, DeepSeek, or implementation details.

Local docs:
${docsBlock}

User question:
${question}`;
};

const readApiGatewayResponse = async (
  response: Response,
  onToken: (token: string) => void,
) => {
  const contentType = response.headers.get("content-type") || "";

  if (contentType.includes("application/json")) {
    const payload = (await response.json()) as {
      answer?: string;
      response?: string;
      content?: string;
      message?: { content?: string };
    };
    onToken(
      payload.answer ||
        payload.response ||
        payload.content ||
        payload.message?.content ||
        "",
    );
    return;
  }

  if (!response.body) {
    onToken(await response.text());
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";

    for (const line of lines) {
      const trimmed = line.replace(/^data:\s*/, "").trim();
      if (!trimmed || trimmed === "[DONE]") continue;

      try {
        const payload = JSON.parse(trimmed) as {
          token?: string;
          answer?: string;
          response?: string;
          content?: string;
          delta?: string;
        };
        onToken(
          payload.token ||
            payload.delta ||
            payload.answer ||
            payload.response ||
            payload.content ||
            "",
        );
      } catch {
        onToken(trimmed);
      }
    }
  }
};

async function streamGenerate(
  question: string,
  prompt: string,
  history: Message[],
  sources: Source[],
  onToken: (token: string) => void,
) {
  if (CHAT_API_URL) {
    const response = await fetch(CHAT_API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question,
        prompt,
        messages: history.map((message) => ({
          role: message.role,
          content: message.content,
        })),
        localSources: sources,
      }),
    });

    if (!response.ok) {
      throw new Error(`API Gateway returned ${response.status}`);
    }

    await readApiGatewayResponse(response, onToken);
    return;
  }

  const response = await fetch("/ollama/api/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: MODEL_NAME,
      prompt,
      stream: true,
      keep_alive: "30m",
      options: {
        temperature: 0.2,
        top_p: 0.85,
        num_ctx: 4096,
        num_predict: 220,
        num_thread: 8,
      },
    }),
  });

  if (!response.ok || !response.body) {
    throw new Error(`Local model returned ${response.status}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";

    for (const line of lines) {
      if (!line.trim()) continue;
      const payload = JSON.parse(line) as { response?: string; done?: boolean };
      if (payload.response) onToken(payload.response);
      if (payload.done) return;
    }
  }
}

function App() {
  const [conversations, setConversations] = useState(loadConversations);
  const [activeId, setActiveId] = useState(
    () => localStorage.getItem(ACTIVE_KEY) || conversations[0]?.id,
  );
  const [input, setInput] = useState("");
  const [docs, setDocs] = useState<KnowledgeDoc[]>([]);
  const [docsStatus, setDocsStatus] = useState("Checking local docs");
  const [isSending, setIsSending] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  const activeConversation =
    conversations.find((conversation) => conversation.id === activeId) ||
    conversations[0];

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(conversations));
  }, [conversations]);

  useEffect(() => {
    if (activeId) localStorage.setItem(ACTIVE_KEY, activeId);
  }, [activeId]);

  useEffect(() => {
    const loadDocs = async () => {
      try {
        const response = await fetch("/sovereign-docs/manifest.json");
        if (!response.ok) {
          setDocsStatus("No local docs loaded");
          return;
        }
        const manifest = await response.json();
        const documents = Array.isArray(manifest.documents)
          ? (manifest.documents as KnowledgeDoc[])
          : [];
        setDocs(documents);
        setDocsStatus(`${documents.length} local docs indexed`);
      } catch {
        setDocsStatus("No local docs loaded");
      }
    };

    void loadDocs();
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: "smooth",
    });
  }, [activeConversation?.messages]);

  const sortedConversations = useMemo(
    () => [...conversations].sort((a, b) => b.updatedAt - a.updatedAt),
    [conversations],
  );

  const updateActive = (updater: (conversation: Conversation) => Conversation) => {
    setConversations((current) =>
      current.map((conversation) =>
        conversation.id === activeConversation.id
          ? updater(conversation)
          : conversation,
      ),
    );
  };

  const startNewChat = () => {
    const next = createConversation();
    setConversations((current) => [next, ...current]);
    setActiveId(next.id);
  };

  const ask = async (question: string) => {
    const trimmed = question.trim();
    if (!trimmed || isSending) return;

    setInput("");
    setIsSending(true);

    const matches = rankDocs(docs, trimmed);
    const sources = matches.map((match, index) => ({
      title: titleForDoc(match.doc, index),
      url: toPublicUrl(match.doc.url || match.doc.path),
    }));
    const images = matches.flatMap((match) => match.doc.images || []);
    const userMessage: Message = {
      id: newId(),
      role: "user",
      content: trimmed,
      createdAt: Date.now(),
    };
    const assistantId = newId();
    const assistantMessage: Message = {
      id: assistantId,
      role: "assistant",
      content: "",
      createdAt: Date.now(),
      sources,
      images,
      confidence: matches.length ? confidenceFor(matches, 0) : 54,
    };

    updateActive((conversation) => ({
      ...conversation,
      title:
        conversation.title === "New chat"
          ? trimmed.slice(0, 56)
          : conversation.title,
      updatedAt: Date.now(),
      messages: [...conversation.messages, userMessage, assistantMessage],
    }));

    let finalText = "";

    try {
      await streamGenerate(
        trimmed,
        buildPrompt(trimmed, matches),
        activeConversation.messages,
        sources,
        (token) => {
        finalText += token;
        updateActive((conversation) => ({
          ...conversation,
          updatedAt: Date.now(),
          messages: conversation.messages.map((message) =>
            message.id === assistantId
              ? {
                  ...message,
                  content: finalText,
                  confidence: confidenceFor(matches, finalText.length),
                }
              : message,
          ),
        }));
        },
      );
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Local model unavailable.";
      updateActive((conversation) => ({
        ...conversation,
        updatedAt: Date.now(),
        messages: conversation.messages.map((entry) =>
          entry.id === assistantId
            ? {
                ...entry,
                content: `I could not reach the local model. ${message}\n\nSources: ${matches.length ? "Local docs were matched but generation failed." : "No local docs loaded."}`,
                confidence: 30,
              }
            : entry,
        ),
      }));
    } finally {
      setIsSending(false);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void ask(input);
  };

  return (
    <main className="app-shell">
      <section className="topbar">
        <div className="brand-lockup">
          <img src="/blackgrid-logo.png" alt="BlackGrid" className="brand-logo" />
          <div>
            <p className="eyebrow">BlackGrid</p>
            <h1>Off Books. Off Grid. On Our Terms.</h1>
          </div>
        </div>
        <button className="ghost-button" type="button">
          Login
        </button>
      </section>

      <section className="workspace">
        <aside className="sidebar">
          <div className="panel-heading">
            <span>History</span>
            <button type="button" onClick={startNewChat}>
              New chat
            </button>
          </div>

          <div className="history-list">
            {sortedConversations.map((conversation) => (
              <button
                className={
                  conversation.id === activeConversation.id
                    ? "history-item active"
                    : "history-item"
                }
                key={conversation.id}
                onClick={() => setActiveId(conversation.id)}
                type="button"
              >
                <span>{conversation.title}</span>
                <small>
                  {new Date(conversation.updatedAt).toLocaleDateString()}
                </small>
              </button>
            ))}
          </div>

          <div className="knowledge-panel">
            <p className="eyebrow">Knowledge base</p>
            <strong>{docsStatus}</strong>
            <span>
              Add public-safe docs at <code>public/sovereign-docs</code> with a
              manifest when you want retrieval.
            </span>
          </div>

          <div className="quick-starts">
            <p className="eyebrow">Quick starts</p>
            {QUICK_STARTS.map((prompt) => (
              <button key={prompt} type="button" onClick={() => void ask(prompt)}>
                {prompt}
              </button>
            ))}
          </div>
        </aside>

        <section className="chat-panel">
          <header className="chat-header">
            <div>
              <p className="eyebrow">Private local response</p>
              <strong>{activeConversation.title}</strong>
            </div>
            <button type="button" onClick={startNewChat}>
              New chat
            </button>
          </header>

          <div className="messages" ref={scrollRef}>
            {activeConversation.messages.map((message) => (
              <article className={`message ${message.role}`} key={message.id}>
                <div className="message-body">
                  <ReactMarkdown>{message.content || "Thinking..."}</ReactMarkdown>
                  {!!message.images?.length && (
                    <div className="doc-images">
                      {message.images.slice(0, 3).map((image) => (
                        <a href={image.url} key={image.url}>
                          <img src={image.url} alt={image.title} />
                          <span>{image.title}</span>
                        </a>
                      ))}
                    </div>
                  )}
                  {!!message.sources?.length && (
                    <div className="sources">
                      {message.sources.map((source) => (
                        <a href={source.url || "#"} key={`${source.title}-${source.url}`}>
                          {source.title}
                        </a>
                      ))}
                    </div>
                  )}
                  {message.role === "assistant" && (
                    <span className="confidence">
                      {message.confidence ?? 0}% confidence
                    </span>
                  )}
                </div>
              </article>
            ))}
          </div>

          <form className="composer" onSubmit={handleSubmit}>
            <textarea
              aria-label="Ask BlackGrid"
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void ask(input);
                }
              }}
              placeholder="Ask for a build plan, farm audit, comms setup, or local-doc answer..."
              value={input}
            />
            <button disabled={isSending || !input.trim()} type="submit">
              {isSending ? "Working" : "Send"}
            </button>
          </form>
        </section>
      </section>
    </main>
  );
}

export default App;
