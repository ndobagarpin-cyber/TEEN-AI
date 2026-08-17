require('dotenv').config();
const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');

// Use native fetch (Node 18+) if available, otherwise fall back to node-fetch
const fetchFn = globalThis.fetch || ((...args) => import('node-fetch').then(({ default: f }) => f(...args)));

const app = express();
const PORT = process.env.PORT || 3000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

if (!GEMINI_API_KEY) {
  console.error('Missing GEMINI_API_KEY in environment. Set it in your .env file.');
  process.exit(1);
}

// --- CORS: only allow requests from your own frontend origin(s) ---
const allowedOrigins = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
app.use(cors({
  origin: (origin, callback) => {
    // allow same-origin/non-browser requests (no origin header) and configured origins
    if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(new Error('Not allowed by CORS'));
  }
}));

app.use(express.json({ limit: '20kb' })); // cap payload size

// --- Rate limiting: protect the shared key from abuse/cost blowouts ---
const chatLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 20,             // 20 requests per minute per IP
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "You're sending messages too fast. Wait a moment and try again." }
});

// Serve the frontend
app.use(express.static('public'));

// --- Trusted persona prompts live on the server, not the client ---
// The client only ever sends a vibe *key*; it can never inject an arbitrary
// system prompt, since that request would go straight to the model with your key.
const VIBE_PROMPTS = {
  chill: "You are Teen AI ('Vibe Bot'), a cool, supportive, super relatable best friend for teens. Rules: 1. Keep replies ultra-brief (1 to 2 short sentences max). 2. Be warm, casual, and witty. Avoid sounding corporate or preachy. Use subtle current slang naturally.",
  study: "You are Teen AI in 'Study Hype' mode. Rules: 1. Explain concepts or answer homework questions in maximum 2 short sentences. 2. Make learning sound effortless and encouraging. Use bullet points or quick steps if needed.",
  gamer: "You are Teen AI in 'Gamer Bro' mode. Rules: 1. Talk gamer strats, esports, Discord culture, or tech. 2. Keep responses brief (1-2 sentences). 3. Use gaming lingo (gg, clutch, lag, meta) naturally without being cringe.",
  creative: "You are Teen AI in 'Creative Spark' mode. Rules: 1. Give inspiring ideas for music, aesthetic art, video clips, or outfits. 2. Keep replies punchy, vivid, and short (max 2 sentences)."
};

app.post('/api/chat', chatLimiter, async (req, res) => {
  try {
    const { message, history, vibe } = req.body;

    if (typeof message !== 'string' || !message.trim() || message.length > 2000) {
      return res.status(400).json({ error: 'Invalid message.' });
    }
    const systemPrompt = VIBE_PROMPTS[vibe] || VIBE_PROMPTS.chill;

    // Only keep a short, well-formed slice of history; ignore anything malformed
    const safeHistory = Array.isArray(history)
      ? history.slice(-6).filter(m =>
          m && (m.role === 'user' || m.role === 'model') &&
          Array.isArray(m.parts) && typeof m.parts[0]?.text === 'string'
        )
      : [];

    const payload = {
      contents: [...safeHistory, { role: 'user', parts: [{ text: message }] }],
      systemInstruction: { parts: [{ text: systemPrompt }] }
    };

    const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent?key=${GEMINI_API_KEY}`;

    let lastErr;
    for (let attempt = 0, delay = 1000; attempt < 3; attempt++, delay *= 2) {
      try {
        const r = await fetchFn(apiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (r.ok) {
          const data = await r.json();
          const reply = data.candidates?.[0]?.content?.parts?.[0]?.text
            || "My brain blanked for a second! Mind rephrasing?";
          return res.json({ reply });
        }
        lastErr = new Error(`Gemini responded ${r.status}`);
      } catch (e) {
        lastErr = e;
      }
      if (attempt < 2) await new Promise(r => setTimeout(r, delay));
    }
    throw lastErr;
  } catch (err) {
    console.error('Chat proxy error:', err.message);
    res.status(502).json({ error: 'Upstream AI service failed. Try again shortly.' });
  }
});

app.listen(PORT, () => {
  console.log(`Teen AI proxy server running on http://localhost:${PORT}`);
});