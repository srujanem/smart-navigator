/**
 * Full-Sentence Hands-Free Voice Command Parser.
 *
 * Understands natural spoken navigation sentences such as:
 *  - "Take me from Room 301 to Room 305"
 *  - "Go to Room 308 without stairs" / "Guide me to 305 using the lift"
 *  - "Where is the nearest washroom?" / "Take me to the exit"
 *  - "Walk to Dr. Rajesh cabin"
 */

import type { GNode, Graph, Person, RouteProfile } from './types';
import { computeOfflineNearestRoute, computeOfflineSearch } from './offlineRouter';
import { extractCanonicalRoomCodes } from './visionEngine';

export interface ParsedVoiceNavigationCommand {
  matched: boolean;
  fromNodeId: string;
  fromName: string;
  toNodeId: string;
  toName: string;
  profile: RouteProfile;
  usedExplicitOrigin: boolean;
}

const NEAREST_FACILITY_PATTERNS: { kind: string; regex: RegExp }[] = [
  { kind: 'washroom', regex: /\b(washroom|toilet|restroom|loo|bathroom|wc|gents|ladies)\b/i },
  { kind: 'lift', regex: /\b(nearest\s+lift|nearest\s+elevator|where\s+is\s+(?:the\s+)?(?:lift|elevator))\b/i },
  { kind: 'stairs', regex: /\b(nearest\s+stairs?|staircase|where\s+is\s+(?:the\s+)?stairs?)\b/i },
  { kind: 'exit', regex: /\b(exit|way\s+out|main\s+gate|main\s+entrance|leave)\b/i },
  { kind: 'canteen', regex: /\b(canteen|cafeteria|mess|food|coffee|lunch)\b/i },
  { kind: 'water', regex: /\b(drinking\s+water|water\s+cooler)\b/i },
  { kind: 'helpdesk', regex: /\b(reception|help\s*desk|enquiry|warden|office)\b/i },
];

function resolveSinglePlacePhrase(
  phrase: string,
  placeNodes: GNode[],
  people: Person[],
  graph: Graph,
): { nodeId: string; name: string } | null {
  const clean = phrase
    .replace(/\b(please|right\s+now|immediately|quickly|fast|room\s+number)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return null;

  const low = clean.toLowerCase();

  // 1. Exact room number / canonical code match (e.g. "301" -> "Room 301")
  const codes = extractCanonicalRoomCodes(clean).filter((c) => !c.startsWith('FAC:'));
  if (codes.length > 0) {
    for (const code of codes) {
      const hit = placeNodes.find((n) => {
        const nCodes = extractCanonicalRoomCodes(`${n.name} ${n.keywords || ''}`);
        return nCodes.includes(code);
      });
      if (hit) return { nodeId: hit.id, name: hit.name };
    }
  }

  // 2. Direct room name match
  const exactRoom =
    placeNodes.find((n) => n.name.toLowerCase() === low) ||
    placeNodes.find(
      (n) => n.name.toLowerCase().includes(low) || low.includes(n.name.toLowerCase()),
    );
  if (exactRoom) {
    return { nodeId: exactRoom.id, name: exactRoom.name };
  }

  // 3. Staff / person name match
  const personHit = people.find(
    (p) => p.name.toLowerCase().includes(low) || low.includes(p.name.toLowerCase()),
  );
  if (personHit) {
    return { nodeId: personHit.target_node_id, name: personHit.name };
  }

  // 4. Lexical / synonym search fallback
  const searchRes = computeOfflineSearch(graph, people, clean);
  if (searchRes.results[0] && searchRes.results[0].score >= 0.72) {
    return {
      nodeId: searchRes.results[0].node_id,
      name: searchRes.results[0].name,
    };
  }

  return null;
}

export function parseSpokenNavigationCommand(
  transcript: string,
  graph: Graph,
  people: Person[],
  defaultFromId?: string | null,
): ParsedVoiceNavigationCommand | null {
  const raw = transcript.replace(/[?.!,]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!raw) return null;

  const placeNodes = graph.nodes.filter((n) => n.is_place);
  if (placeNodes.length === 0) return null;

  const fallbackOrigin =
    placeNodes.find((n) => n.id === defaultFromId) ??
    placeNodes.find((n) => n.kind.toLowerCase().includes('entrance')) ??
    placeNodes[0];

  // Detect Lift-Only / Step-Free request in the spoken sentence
  const wantsLiftOnly =
    /\b(without\s+stairs?|no\s+stairs?|avoid\s+stairs?|lift\s+only|using\s+(?:the\s+)?(?:lift|elevator)|by\s+(?:lift|elevator)|via\s+(?:lift|elevator)|wheelchair|accessible|step[- ]?free)\b/i.test(
      raw,
    );
  const profile: RouteProfile = wantsLiftOnly ? 'wheelchair' : 'walk';

  // Strip lift/accessibility modifiers before extracting place names
  const stripped = raw
    .replace(
      /\b(without\s+stairs?|no\s+stairs?|avoid\s+stairs?|lift\s+only|using\s+(?:the\s+)?(?:lift|elevator)|by\s+(?:lift|elevator)|via\s+(?:lift|elevator)|on\s+wheelchair|wheelchair|step[- ]?free)\b/gi,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();

  // Pattern A: "from <Origin> to <Destination>"
  const fromToMatch = stripped.match(
    /(?:^|\b)from\s+(.+?)\s+(?:to|towards|into|till|until)\s+(.+)$/i,
  );
  if (fromToMatch) {
    const orig = resolveSinglePlacePhrase(fromToMatch[1], placeNodes, people, graph);
    const dest = resolveSinglePlacePhrase(fromToMatch[2], placeNodes, people, graph);
    if (orig && dest && orig.nodeId !== dest.nodeId) {
      return {
        matched: true,
        fromNodeId: orig.nodeId,
        fromName: orig.name,
        toNodeId: dest.nodeId,
        toName: dest.name,
        profile,
        usedExplicitOrigin: true,
      };
    }
  }

  // Pattern B: "<Go/Take me> to <Destination> from <Origin>"
  const toFromMatch = stripped.match(
    /(?:to|towards|reach|find|visit)\s+(.+?)\s+from\s+(.+)$/i,
  );
  if (toFromMatch) {
    const dest = resolveSinglePlacePhrase(toFromMatch[1], placeNodes, people, graph);
    const orig = resolveSinglePlacePhrase(toFromMatch[2], placeNodes, people, graph);
    if (orig && dest && orig.nodeId !== dest.nodeId) {
      return {
        matched: true,
        fromNodeId: orig.nodeId,
        fromName: orig.name,
        toNodeId: dest.nodeId,
        toName: dest.name,
        profile,
        usedExplicitOrigin: true,
      };
    }
  }

  // Pattern C: "Nearest washroom / exit / lift / canteen"
  const isActionOrQuestion =
    /\b(nearest|closest|where\s+is|take\s+me|go\s+to|guide\s+me|show\s+me|find|walk\s+to|directions?\s+to|navigate\s+to)\b/i.test(
      stripped,
    );
  if (isActionOrQuestion) {
    for (const pat of NEAREST_FACILITY_PATTERNS) {
      if (pat.regex.test(stripped)) {
        try {
          const nearest = computeOfflineNearestRoute(
            graph,
            fallbackOrigin.id,
            pat.kind,
            profile,
          );
          const destNode = graph.nodes.find((n) => n.id === nearest.to_node);
          if (destNode && destNode.id !== fallbackOrigin.id) {
            return {
              matched: true,
              fromNodeId: fallbackOrigin.id,
              fromName: fallbackOrigin.name,
              toNodeId: destNode.id,
              toName: destNode.name,
              profile,
              usedExplicitOrigin: false,
            };
          }
        } catch {
          // Continue to standard destination resolution
        }
      }
    }
  }

  // Pattern D: Single destination command ("Go to Room 305", "Guide me to Lab 2", or "Room 305")
  const destPhrase = stripped
    .replace(
      /^(?:please\s+)?(?:can\s+you\s+)?(?:take\s+me|guide\s+me|show\s+me(?:\s+the\s+way)?|navigate|directions?|walk|go|route|how\s+to\s+go|how\s+do\s+i\s+get|where\s+is)\s+(?:to|towards|for)?\s*/i,
      '',
    )
    .trim();

  const singleDest = resolveSinglePlacePhrase(destPhrase || stripped, placeNodes, people, graph);
  if (singleDest) {
    let origin = fallbackOrigin;
    if (origin.id === singleDest.nodeId) {
      const alt = placeNodes.find((n) => n.id !== singleDest.nodeId);
      if (alt) origin = alt;
    }
    if (origin.id !== singleDest.nodeId) {
      return {
        matched: true,
        fromNodeId: origin.id,
        fromName: origin.name,
        toNodeId: singleDest.nodeId,
        toName: singleDest.name,
        profile,
        usedExplicitOrigin: false,
      };
    }
  }

  return null;
}
