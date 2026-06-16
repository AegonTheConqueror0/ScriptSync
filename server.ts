import express from "express";
import path from "path";
import dotenv from "dotenv";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI } from "@google/genai";

dotenv.config();

const app = express();
const PORT = 3000;

// Set up server-side parsers with generous limits for audio streams
app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ limit: "50mb", extended: true }));

// Shared server-side Gemini AI client
let aiClient: GoogleGenAI | null = null;
function getGeminiClient() {
  if (!aiClient) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
       console.warn("GEMINI_API_KEY is not defined in environment variables. Setup Gemini in Settings > Secrets.");
    }
    aiClient = new GoogleGenAI({
      apiKey: apiKey || "MOCK_KEY",
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        }
      }
    });
  }
  return aiClient;
}

// Endpoint to transcribe recorded audio to LRC (lyric timestamps) format
app.post("/api/transcribe", async (req, res) => {
  try {
    const { audio, filename, modelType } = req.body;
    if (!audio) {
      return res.status(400).json({ error: "Missing audio data in base64 format." });
    }

    const ai = getGeminiClient();
    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({
        error: "Gemini API key is not configured. Please add GEMINI_API_KEY inside the Secrets panel of Google AI Studio."
      });
    }

    // Audio input preparation
    const audioPart = {
      inlineData: {
        mimeType: "audio/wav",
        data: audio, // base64 string
      }
    };

    // Prompt Gemini to transcribe the audio into LRC format
    const promptPart = {
      text: "You are an expert audio transcriptionist for podcasts and voice-over scripts. " +
            "Your task is to transcribe this audio recording and encode it like synchronized song lyrics " +
            "using the standard LRC format. " +
            "\n\nRules:\n" +
            "1. Output format MUST strictly follow LRC timestamp syntax: [mm:ss.xx] lyric text line (where mm is minutes, ss is seconds, xx is hundredths of a second. If hundredths of a second are not precise, use .00, .25, .50, .75). Example: [00:04.50] Hello and welcome to today's podcast.\n" +
            "2. Break down the script into natural, reader-friendly sentences/phrases of about 5-10 words on each line.\n" +
            "3. Return ONLY the raw LRC plaintext lines. Do NOT wrap the output in markdown code blocks (such as ```lrc or ```), and do not add any additional explanations, headers, metadata tags (like [ti:Podcast]), or commentary. Begin directly with the first timestamp [00:00.xx] or [00:01.xx] based on the speech.\n" +
            "4. Ensure timestamps correspond precisely with when the words are spoken in the recording."
    };

    const model = modelType || "gemini-3.5-flash";

    console.log(`Transcribing audio using ${model}...`);
    const response = await ai.models.generateContent({
      model: model,
      contents: [audioPart, promptPart],
    });

    const lrcContent = response.text || "";
    console.log("Transcription successfully completed.");

    return res.json({
      success: true,
      lrc: lrcContent.trim(),
    });
  } catch (error: any) {
    console.error("Transcription error:", error);
    return res.status(500).json({ error: error.message || "An error occurred during transcription." });
  }
});

// Start server
async function start() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`[Server] running on http://0.0.0.0:${PORT}`);
  });
}

start().catch((err) => {
  console.error("Failed to start server", err);
});
