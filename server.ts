import 'dotenv/config';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import express, { type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { createServer as createViteServer } from 'vite';
import { initializeApp as initializeAdminApp, getApps as getAdminApps, type App as AdminApp } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { GoogleGenAI, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface FirebaseClientConfig {
  projectId?: string;
  [key: string]: unknown;
}

interface AuthedRequest extends Request {
  firebaseUser?: {
    uid: string;
    email?: string;
  };
}

function loadFirebaseConfig(): FirebaseClientConfig | null {
  try {
    const configPath = path.resolve(__dirname, 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      return JSON.parse(fs.readFileSync(configPath, 'utf8')) as FirebaseClientConfig;
    }
  } catch (err) {
    console.warn('[TaskFlow] Could not read firebase-applet-config.json:', err);
  }
  return null;
}

const firebaseConfig = loadFirebaseConfig();

let adminApp: AdminApp | null = null;
if (firebaseConfig && firebaseConfig.projectId) {
  const existing = getAdminApps();
  adminApp =
    existing.length > 0
      ? existing[0]
      : initializeAdminApp({ projectId: String(firebaseConfig.projectId) });
}

function getConfiguredGeminiKey(): string {
  const raw = String(process.env.GEMINI_API_KEY || '').trim();
  if (!raw || raw === 'MY_GEMINI_API_KEY') return '';
  return raw;
}

function getGenAiClient(): GoogleGenAI {
  const apiKey = getConfiguredGeminiKey();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY_MISSING');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function requireFirebaseAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!adminApp) {
    res.status(503).json({ error: 'Firebase authentication verification is not configured on the server.' });
    return;
  }
  const authHeader = String(req.headers.authorization || '');
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  const idToken = match ? match[1].trim() : '';
  if (!idToken) {
    res.status(401).json({ error: 'Authentication required. Missing Bearer token.' });
    return;
  }

  try {
    const decoded = await getAdminAuth(adminApp).verifyIdToken(idToken);
    req.firebaseUser = {
      uid: decoded.uid,
      email: decoded.email,
    };
    next();
  } catch (_err) {
    res.status(401).json({ error: 'Invalid or expired Firebase authentication token.' });
  }
}

const ALLOWED_AUDIO_MIME_TYPES = new Set([
  'audio/webm',
  'audio/mp4',
  'audio/mpeg',
  'audio/mp3',
  'audio/ogg',
  'audio/wav',
  'audio/x-wav',
  'audio/flac',
  'audio/aac',
  'video/webm',
  'video/mp4',
]);

function normalizeMimeType(raw: unknown): string {
  const base = String(raw || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (base === 'audio/mp3') return 'audio/mpeg';
  return base;
}

function cleanStringList(input: unknown, fallback: string[], maxItems = 30, maxLen = 500): string[] {
  if (!Array.isArray(input)) return fallback;
  const cleaned = input
    .map((item) => String(item || '').trim().slice(0, maxLen))
    .filter((item) => item.length > 0)
    .slice(0, maxItems);
  return cleaned.length > 0 ? cleaned : fallback;
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.set('trust proxy', 1);
  app.use(
    helmet({
      contentSecurityPolicy: false,
      frameguard: false,
    }),
  );
  app.use(cors());

  // Larger JSON body limit specifically for audio transcription payloads
  app.post(
    '/api/meetings/transcribe',
    express.json({ limit: '25mb' }),
    requireFirebaseAuth,
    async (req: AuthedRequest, res: Response) => {
      const apiKey = getConfiguredGeminiKey();
      if (!apiKey) {
        res.status(503).json({
          error:
            'Speech-to-text requires GEMINI_API_KEY to be configured in server secrets (Settings -> Secrets).',
        });
        return;
      }

      const audioBase64 = typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64.trim() : '';
      const cleanMime = normalizeMimeType(req.body?.mimeType);

      if (!audioBase64 || audioBase64.length > 24 * 1024 * 1024) {
        res.status(400).json({ error: 'A valid recorded audio payload (under 18 MB) is required.' });
        return;
      }
      if (!ALLOWED_AUDIO_MIME_TYPES.has(cleanMime)) {
        res.status(400).json({ error: `Unsupported audio format: ${cleanMime || 'unknown'}.` });
        return;
      }

      try {
        const ai = getGenAiClient();
        const response = await ai.models.generateContent({
          model: 'gemini-3.5-transcribe',
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: cleanMime,
                  data: audioBase64,
                },
              },
              {
                text: 'Transcribe the spoken meeting audio verbatim. Return only the spoken words cleanly without adding commentary or inventing dialogue. If there is only silence or background noise with no discernible speech, return an empty string.',
              },
            ],
          },
        });

        const text = String(response.text || '').trim();
        res.json({
          text,
          source: 'gemini-3.5-transcribe',
        });
      } catch (err) {
        console.error('[TaskFlow] Audio transcription failed:', err);
        const msg = err instanceof Error ? err.message : 'Transcription failed.';
        if (msg === 'GEMINI_API_KEY_MISSING') {
          res.status(503).json({
            error:
              'Speech-to-text requires GEMINI_API_KEY to be configured in server secrets (Settings -> Secrets).',
          });
          return;
        }
        res.status(502).json({
          error: 'Could not transcribe meeting audio via Gemini Speech-to-Text. Check server configuration and try again.',
        });
      }
    },
  );

  app.use(express.json({ limit: '1mb' }));

  app.post('/api/meetings/generate-mom', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const apiKey = getConfiguredGeminiKey();
    if (!apiKey) {
      res.status(503).json({
        error:
          'AI MoM generation requires GEMINI_API_KEY to be configured in server secrets (Settings -> Secrets).',
      });
      return;
    }

    const title = String(req.body?.title || '').trim().slice(0, 160);
    const agenda = String(req.body?.agenda || '').trim().slice(0, 2000);
    const meetingDate = String(req.body?.meetingDate || '').trim().slice(0, 30);
    const startTime = String(req.body?.startTime || '').trim().slice(0, 20);
    const meetingType = String(req.body?.meetingType || '').trim().slice(0, 30);
    const participants = Array.isArray(req.body?.participants)
      ? req.body.participants.map((p: unknown) => String(p || '').trim().slice(0, 100)).filter(Boolean).slice(0, 50)
      : [];
    const rawSegments = Array.isArray(req.body?.transcriptSegments) ? req.body.transcriptSegments : [];

    const validSegments = rawSegments
      .map((seg: { speakerName?: unknown; text?: unknown; recordedAt?: unknown }) => ({
        speakerName: String(seg?.speakerName || 'Participant').trim().slice(0, 100),
        text: String(seg?.text || '').trim().slice(0, 10000),
        recordedAt: String(seg?.recordedAt || '').trim().slice(0, 40),
      }))
      .filter((seg: { text: string }) => seg.text.length > 0);

    const combinedText = validSegments.map((s: { text: string }) => s.text).join(' ').trim();
    const wordCount = combinedText ? combinedText.split(/\s+/).filter(Boolean).length : 0;

    if (validSegments.length === 0 || wordCount === 0) {
      res.status(400).json({
        error: 'Minutes of Meeting (MoM) cannot be generated because no meeting transcript is available.',
      });
      return;
    }

    if (!title) {
      res.status(400).json({ error: 'Meeting title is required.' });
      return;
    }

    const transcriptBlock = validSegments
      .map(
        (seg: { speakerName: string; recordedAt: string; text: string }, idx: number) =>
          `[${idx + 1}] ${seg.speakerName}${seg.recordedAt ? ` (${seg.recordedAt})` : ''}: ${seg.text}`,
      )
      .join('\n');

    const promptText = [
      'Generate structured Minutes of Meeting (MoM) STRICTLY from the recorded transcript below.',
      '',
      'CRITICAL GROUNDING RULES:',
      '1. Use ONLY information explicitly spoken in the transcript below and the provided meeting metadata.',
      '2. NEVER invent, guess, or fabricate discussion points, decisions, action items, responsible persons, deadlines, or a next meeting date.',
      '3. Clearly distinguish confirmed DECISIONS (importantDecisions) from non-binding SUGGESTIONS/ideas (suggestions).',
      '4. If a topic category was NOT discussed in the transcript, return ["Not discussed"] for list fields (or "Not discussed" for nextMeetingDate, or [] for actionItems).',
      '5. For actionItems, extract each specific committed task, its responsiblePerson ("Not discussed" if no one was assigned in the transcript), and its deadline ("Not discussed" if no deadline was mentioned).',
      '',
      `Meeting Title: ${title}`,
      `Date & Time: ${meetingDate || 'Not specified'} ${startTime || ''}`.trim(),
      `Meeting Type: ${meetingType || 'Online'}`,
      `Participants: ${participants.length > 0 ? participants.join(', ') : 'Not listed'}`,
      `Agenda: ${agenda || 'Not discussed'}`,
      '',
      'RECORDED TRANSCRIPT:',
      transcriptBlock,
    ].join('\n');

    try {
      const ai = getGenAiClient();
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: promptText,
        config: {
          systemInstruction:
            'You are a factual corporate meeting secretary. Extract accurate Minutes of Meeting strictly grounded in the provided verbatim transcript. Never fabricate details not present in the transcript.',
          temperature: 0.1,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              keyDiscussionPoints: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              importantDecisions: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              suggestions: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              actionItems: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    item: { type: Type.STRING },
                    responsiblePerson: { type: Type.STRING },
                    deadline: { type: Type.STRING },
                  },
                  required: ['item', 'responsiblePerson', 'deadline'],
                },
              },
              deadlines: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              nextMeetingDate: {
                type: Type.STRING,
              },
              meetingSummary: {
                type: Type.STRING,
              },
            },
            required: [
              'keyDiscussionPoints',
              'importantDecisions',
              'suggestions',
              'actionItems',
              'deadlines',
              'nextMeetingDate',
              'meetingSummary',
            ],
          },
        },
      });

      const rawJson = String(response.text || '').trim();
      const parsed = JSON.parse(rawJson) as Record<string, unknown>;

      const actionItems = Array.isArray(parsed.actionItems)
        ? parsed.actionItems
            .map((a: unknown) => {
              const row = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
              const item = String(row.item || '').trim().slice(0, 500);
              if (!item || item.toLowerCase() === 'not discussed') return null;
              return {
                item,
                responsiblePerson: String(row.responsiblePerson || '').trim().slice(0, 120) || 'Not discussed',
                deadline: String(row.deadline || '').trim().slice(0, 120) || 'Not discussed',
              };
            })
            .filter((x): x is { item: string; responsiblePerson: string; deadline: string } => Boolean(x))
            .slice(0, 50)
        : [];

      const mom = {
        meetingTitle: title,
        meetingDateTime: `${meetingDate || 'Not specified'}${startTime ? ' at ' + startTime : ''}`.slice(0, 120),
        participants: participants.length > 0 ? participants : ['Not listed'],
        agenda: agenda || 'Not discussed',
        keyDiscussionPoints: cleanStringList(parsed.keyDiscussionPoints, ['Not discussed'], 50, 500),
        importantDecisions: cleanStringList(parsed.importantDecisions, ['Not discussed'], 50, 500),
        suggestions: cleanStringList(parsed.suggestions, ['Not discussed'], 50, 500),
        actionItems,
        deadlines: cleanStringList(parsed.deadlines, ['Not discussed'], 50, 500),
        nextMeetingDate: String(parsed.nextMeetingDate || '').trim().slice(0, 200) || 'Not discussed',
        meetingSummary:
          String(parsed.meetingSummary || '').trim().slice(0, 4000) ||
          'Summary generated from recorded meeting transcript.',
        transcriptWordCount: wordCount,
      };

      res.json({ mom });
    } catch (err) {
      console.error('[TaskFlow] MoM generation failed:', err);
      const msg = err instanceof Error ? err.message : 'MoM generation failed.';
      if (msg === 'GEMINI_API_KEY_MISSING') {
        res.status(503).json({
          error:
            'AI MoM generation requires GEMINI_API_KEY to be configured in server secrets (Settings -> Secrets).',
        });
        return;
      }
      res.status(502).json({
        error: 'Could not generate Minutes of Meeting from the transcript. Please try regenerating.',
      });
    }
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      provider: 'firebase',
      firebaseConfigured: Boolean(firebaseConfig && firebaseConfig.projectId),
      projectId: firebaseConfig ? firebaseConfig.projectId : null,
      geminiConfigured: Boolean(getConfiguredGeminiKey()),
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'mpa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[TaskFlow] Firebase-backed server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('[TaskFlow] Failed to start server:', err);
  process.exit(1);
});
