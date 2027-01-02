/**
 * Gemini Multimodal AI Floor-Plan & Hand-Drawn Sketch Reader (Admin Studio).
 *
 * Uses Google Gemini 2.5 Flash Vision with strict JSON schema output to recognize
 * every real room, lab, entrance, staircase, elevator, and washroom on uploaded
 * CAD blueprints OR rough hand-drawn floor sketches — while filtering out wall
 * dimensions, CAD door-swing arc letters ("A", "B"), and title-block noise.
 */

import type { BlueprintTransform } from './types';
import {
  type BlueprintDetectedLabel,
  type BlueprintScanResult,
  classifyBlueprintLabel,
  projectBlueprintPointToWorld,
} from './visionEngine';

const GEMINI_KEY_STORAGE = 'navigator_gemini_api_key_v1';

export function getStoredGeminiApiKey(): string {
  const envKey = (
    (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_GEMINI_API_KEY || ''
  ).trim();
  if (envKey) return envKey;
  if (typeof window === 'undefined') return '';
  try {
    return (window.localStorage.getItem(GEMINI_KEY_STORAGE) || '').trim();
  } catch {
    return '';
  }
}

export function saveStoredGeminiApiKey(key: string): void {
  if (typeof window === 'undefined') return;
  try {
    const clean = key.trim();
    if (clean) {
      window.localStorage.setItem(GEMINI_KEY_STORAGE, clean);
    } else {
      window.localStorage.removeItem(GEMINI_KEY_STORAGE);
    }
  } catch {
    // Ignore storage errors
  }
}

async function imageSourceToBase64Jpeg(
  source: File | string,
): Promise<{ base64: string; mimeType: string; width: number; height: number }> {
  const blob: Blob =
    typeof source !== 'string'
      ? source
      : await fetch(source).then((r) => {
          if (!r.ok) throw new Error('Could not load floor plan image.');
          return r.blob();
        });

  const objUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.crossOrigin = 'anonymous';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode floor plan image.'));
      el.src = objUrl;
    });

    const natW = Math.max(1, img.naturalWidth || img.width || 1000);
    const natH = Math.max(1, img.naturalHeight || img.height || 700);
    const scale = Math.min(1, 1600 / Math.max(natW, natH));
    const cw = Math.max(64, Math.round(natW * scale));
    const ch = Math.max(64, Math.round(natH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D unavailable.');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(img, 0, 0, cw, ch);

    const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
    const comma = dataUrl.indexOf(',');
    return {
      base64: comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl,
      mimeType: 'image/jpeg',
      width: natW,
      height: natH,
    };
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

interface GeminiFloorRoomRaw {
  name?: string;
  kind?: string;
  nx?: number;
  ny?: number;
  confidence?: number;
}

export async function analyzeBlueprintWithGeminiAi(
  source: File | string,
  building: { x: number; y: number; w: number; d: number },
  transform?: BlueprintTransform | null,
  explicitApiKey?: string,
): Promise<BlueprintScanResult> {
  const apiKey = (explicitApiKey ?? getStoredGeminiApiKey()).trim();
  if (!apiKey) {
    throw new Error('Please paste your Gemini API key first (free from Google AI Studio).');
  }

  const encoded = await imageSourceToBase64Jpeg(source);

  const prompt = [
    'You are an expert indoor mapping & architectural floor-plan reader.',
    'Inspect this floor plan or hand-drawn building sketch carefully and list EVERY distinct room, lab, office, entrance, exit, staircase, elevator/lift, washroom/toilet, or cafeteria.',
    'Rules:',
    '1. Return normalized center coordinates (nx, ny) between 0.0 and 1.0 for each room/facility, where (0,0) is the top-left corner of the image and (1,1) is the bottom-right corner.',
    '2. Format numbered rooms cleanly like "Room 301", "Room 302", "Lab 2", etc. Keep facility names clear like "Stairs", "Lift", "Washroom", "Main Entrance".',
    '3. DO NOT include generic "Corridor" / "Hallway" text, wall dimensions (e.g. 5000mm, 12m x 8m), scale bars, compass arrows, title-block metadata, or stray single-letter door-swing labels ("A", "B").',
    '4. Deduplicate so each room appears only once at the center of its room box.',
  ].join('\n');

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
            {
              inlineData: {
                mimeType: encoded.mimeType,
                data: encoded.base64,
              },
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'OBJECT',
          properties: {
            rooms: {
              type: 'ARRAY',
              items: {
                type: 'OBJECT',
                properties: {
                  name: { type: 'STRING' },
                  kind: {
                    type: 'STRING',
                    enum: [
                      'room',
                      'stairs',
                      'lift',
                      'washroom',
                      'entrance',
                      'exit',
                      'reception',
                      'cafeteria',
                      'pharmacy',
                      'emergency',
                    ],
                  },
                  nx: { type: 'NUMBER' },
                  ny: { type: 'NUMBER' },
                  confidence: { type: 'NUMBER' },
                },
                required: ['name', 'kind', 'nx', 'ny'],
              },
            },
          },
          required: ['rooms'],
        },
      },
    }),
  });

  if (!resp.ok) {
    const errJson = (await resp.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    throw new Error(
      errJson?.error?.message || `Gemini Vision request failed (HTTP ${resp.status}).`,
    );
  }

  const payload = (await resp.json()) as {
    candidates?: {
      content?: {
        parts?: { text?: string }[];
      };
    }[];
  };

  const rawText = payload.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
  const parsed = JSON.parse(rawText) as { rooms?: GeminiFloorRoomRaw[] };
  const rawRooms = Array.isArray(parsed.rooms) ? parsed.rooms : [];

  const seenNames = new Set<string>();
  const labels: BlueprintDetectedLabel[] = [];

  rawRooms.forEach((rm, idx) => {
    const cleanName = (rm.name || '').replace(/\s+/g, ' ').trim();
    if (!cleanName || /^(corridor|hallway|passage)$/i.test(cleanName)) return;
    const key = cleanName.toLowerCase();
    if (seenNames.has(key)) return;
    seenNames.add(key);

    const nx = Math.max(0.02, Math.min(0.98, Number(rm.nx) || 0.5));
    const ny = Math.max(0.02, Math.min(0.98, Number(rm.ny) || 0.5));
    const cls = classifyBlueprintLabel(`${cleanName} ${rm.kind || ''}`);
    const allowedKinds = new Set([
      'room',
      'stairs',
      'lift',
      'washroom',
      'entrance',
      'exit',
      'reception',
      'cafeteria',
      'pharmacy',
      'emergency',
    ]);
    const finalKind =
      rm.kind && allowedKinds.has(rm.kind) && rm.kind !== 'room' ? rm.kind : cls.kind;

    const world = projectBlueprintPointToWorld(
      nx,
      ny,
      encoded.width,
      encoded.height,
      building,
      transform,
    );

    labels.push({
      id: `gemini-rm-${idx}-${Math.round(nx * 1000)}-${Math.round(ny * 1000)}`,
      nx,
      ny,
      w: 0.08,
      h: 0.05,
      x: world.x,
      y: world.y,
      raw_text: cleanName,
      name: /^\d{2,4}[A-Za-z]?$/.test(cleanName) ? `Room ${cleanName.toUpperCase()}` : cleanName,
      kind: finalKind,
      category: cls.category,
      is_place: true,
      confidence: Math.max(0.75, Math.min(0.99, Number(rm.confidence) || 0.96)),
    });
  });

  return {
    labels,
    engine: 'gemini-2.5-flash-vision',
    imageWidth: encoded.width,
    imageHeight: encoded.height,
  };
}
