import { getFacilityOperatingStatus } from './datasetIntelligence';
import { getVenueExamRules, lookupExamOrEvent } from './examStore';
import { estimateWalkSteps, formatLevel } from './locationStore';
import { computeDistancesFromNode, type NodeDistanceInfo } from './offlineRouter';
import type { GNode, Graph, Person, RouteProfile, VenueDetail } from './types';

export interface ConciergeActionRoute {
  label: string;
  url: string;
  profile: RouteProfile;
  distanceM?: number;
  stops: GNode[];
  isMultiStop: boolean;
  isEmergency?: boolean;
}

export interface ConciergeMatchedSpot {
  node: GNode;
  person?: Person;
  distanceM: number | null;
  reasonBadge: string;
  statusNote?: string;
}

export interface ConciergeReply {
  id: string;
  headline: string;
  answer: string;
  profile: RouteProfile;
  closureNotice: string | null;
  primaryRoute: ConciergeActionRoute | null;
  matches: ConciergeMatchedSpot[];
  followUpSuggestions: string[];
}

interface IntentCluster {
  id: string;
  label: string;
  triggers: string[];
  targetTerms: string[];
  targetKinds?: string[];
  targetCategories?: string[];
  emergency?: boolean;
}

const INTENT_CLUSTERS: IntentCluster[] = [
  {
    id: 'emergency',
    label: 'Emergency & Trauma Care',
    triggers: [
      'emergency', 'trauma', 'accident', 'bleeding', 'fracture', 'broken bone',
      'chest pain', 'heart attack', 'unconscious', 'fainted', 'stroke', 'burn',
      'casualty', 'urgent', 'sos', 'ambulance', 'icu', 'critical',
    ],
    targetTerms: ['emergency', 'trauma', 'casualty', 'icu', 'triage', 'first aid', 'exit'],
    targetKinds: ['emergency', 'exit'],
    targetCategories: ['emergency'],
    emergency: true,
  },
  {
    id: 'general_medical',
    label: 'OPD & Medical Consultation',
    triggers: [
      'fever', 'cough', 'cold', 'flu', 'headache', 'stomach', 'pain', 'sick',
      'doctor', 'checkup', 'consult', 'consultation', 'opd', 'outpatient',
      'physician', 'symptom', 'appointment', 'clinic',
    ],
    targetTerms: ['opd', 'medicine', 'clinic', 'general', 'consult', 'triage', 'reception', 'department'],
    targetCategories: ['department'],
  },
  {
    id: 'diagnostics',
    label: 'Diagnostics, Lab & Imaging',
    triggers: [
      'blood test', 'test', 'xray', 'x-ray', 'mri', 'ct', 'scan', 'ultrasound',
      'sonography', 'ecg', 'ekg', 'pathology', 'sample', 'lab report', 'radiology', 'imaging',
    ],
    targetTerms: ['lab', 'pathology', 'radiology', 'imaging', 'x-ray', 'xray', 'mri', 'ct', 'diagnostic', 'scan'],
    targetCategories: ['diagnostics'],
  },
  {
    id: 'pharmacy_billing',
    label: 'Pharmacy & Billing',
    triggers: [
      'medicine', 'tablet', 'pill', 'prescription', 'drug', 'pharmacy', 'chemist',
      'dispensary', 'medical store', 'bill', 'billing', 'cashier', 'insurance', 'claim', 'discharge',
    ],
    targetTerms: ['pharmacy', 'chemist', 'dispensary', 'billing', 'cash', 'accounts', 'insurance', 'reception'],
    targetKinds: ['pharmacy', 'reception'],
    targetCategories: ['pharmacy'],
  },
  {
    id: 'fees_admin',
    label: 'Admissions, Fees & Office',
    triggers: [
      'fee', 'fees', 'pay', 'payment', 'tuition', 'scholarship', 'admission', 'enroll',
      'transcript', 'certificate', 'bonafide', 'id card', 'office', 'admin', 'registrar',
      'principal', 'dean', 'director', 'helpdesk', 'help desk', 'enquiry', 'inquiry', 'information',
    ],
    targetTerms: ['admin', 'office', 'accounts', 'fee', 'admission', 'registrar', 'principal', 'dean', 'reception', 'help', 'desk'],
    targetKinds: ['reception'],
    targetCategories: ['administration'],
  },
  {
    id: 'labs_academic',
    label: 'Labs, Classrooms & Workshops',
    triggers: [
      'coding', 'computer', 'programming', 'experiment', 'practical', 'workshop',
      'research', 'lecture', 'class', 'classroom', 'tutorial', 'project lab',
    ],
    targetTerms: ['lab', 'computer', 'workshop', 'classroom', 'lecture', 'room', 'studio'],
    targetCategories: ['academic', 'labs'],
  },
  {
    id: 'library_study',
    label: 'Library & Quiet Study',
    triggers: ['book', 'books', 'library', 'study', 'reading', 'quiet', 'journal', 'borrow', 'reference'],
    targetTerms: ['library', 'reading', 'study', 'learning', 'resource'],
    targetCategories: ['academic'],
  },
  {
    id: 'events_auditorium',
    label: 'Auditorium & Seminar Halls',
    triggers: [
      'seminar', 'auditorium', 'conference', 'workshop', 'event', 'placement',
      'interview', 'ceremony', 'orientation', 'fest', 'talk', 'presentation', 'hall',
    ],
    targetTerms: ['auditorium', 'seminar', 'conference', 'hall', 'amphitheater', 'placement'],
  },
  {
    id: 'food_cafe',
    label: 'Cafeteria, Food & Water',
    triggers: [
      'hungry', 'food', 'eat', 'lunch', 'breakfast', 'dinner', 'snack', 'coffee',
      'tea', 'cafe', 'cafeteria', 'canteen', 'mess', 'dining', 'water', 'drink', 'food court',
    ],
    targetTerms: ['cafe', 'cafeteria', 'canteen', 'mess', 'dining', 'food', 'pantry', 'coffee'],
    targetKinds: ['cafeteria'],
    targetCategories: ['amenities', 'hostel'],
  },
  {
    id: 'washroom',
    label: 'Washroom / Restroom',
    triggers: ['washroom', 'restroom', 'toilet', 'bathroom', 'wc', 'loo', 'lavatory', 'gents', 'ladies', 'urinal'],
    targetTerms: ['washroom', 'restroom', 'toilet', 'wc', 'lavatory'],
    targetKinds: ['washroom'],
    targetCategories: ['amenities', 'facilities'],
  },
  {
    id: 'exit_gate',
    label: 'Entrance, Exit & Parking',
    triggers: ['exit', 'way out', 'leave', 'main gate', 'entrance', 'lobby', 'cab', 'taxi', 'auto', 'bus', 'parking', 'out'],
    targetTerms: ['entrance', 'main gate', 'exit', 'lobby', 'foyer', 'gate'],
    targetKinds: ['entrance', 'exit'],
  },
  {
    id: 'vertical_transit',
    label: 'Elevator / Lift & Stairs',
    triggers: ['lift', 'elevator', 'stairs', 'staircase', 'escalator', 'go up', 'go down'],
    targetTerms: ['lift', 'elevator', 'stairs', 'staircase'],
    targetKinds: ['lift', 'stairs'],
    targetCategories: ['transit'],
  },
];

const STOPWORDS = new Set([
  'where', 'is', 'are', 'the', 'a', 'an', 'to', 'go', 'take', 'me', 'find', 'show',
  'how', 'do', 'i', 'can', 'get', 'reach', 'navigate', 'route', 'from', 'at', 'in',
  'on', 'of', 'for', 'my', 'please', 'need', 'want', 'looking', 'tell', 'way', 'there',
  'any', 'near', 'nearest', 'closest', 'right', 'now', 'available', 'free', 'room',
]);

function normalizeText(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').replace(/\s+/g, ' ').trim();
}

function detectRequestedProfile(qLow: string): RouteProfile {
  if (/(stretcher|bed transport|gurney| trolley)/.test(qLow)) return 'stretcher';
  if (/(wheelchair|step-free|step free|accessible|ramp|no stairs|avoid stairs|disabled|elderly|crutches)/.test(qLow)) {
    return 'wheelchair';
  }
  return 'walk';
}

function detectFloorConstraint(qLow: string, currentLevel: number | null): number | null {
  if (/\b(ground\s*floor|level\s*0|floor\s*0|\bgf\b)\b/.test(qLow)) return 0;
  if (/\b(first\s*floor|1st\s*floor|floor\s*1|level\s*1|\bf1\b)\b/.test(qLow)) return 1;
  if (/\b(second\s*floor|2nd\s*floor|floor\s*2|level\s*2|\bf2\b)\b/.test(qLow)) return 2;
  if (/\b(third\s*floor|3rd\s*floor|floor\s*3|level\s*3|\bf3\b)\b/.test(qLow)) return 3;
  if (/\b(fourth\s*floor|4th\s*floor|floor\s*4|level\s*4|\bf4\b)\b/.test(qLow)) return 4;
  if (/\b(basement|lower\s*ground|\bb1\b)\b/.test(qLow)) return -1;
  if (/\b(this\s*floor|same\s*floor|my\s*floor|current\s*floor)\b/.test(qLow) && currentLevel !== null) {
    return currentLevel;
  }
  return null;
}

function scoreNodeForFragment(
  fragment: string,
  nodes: GNode[],
  people: Person[],
  distances: Record<string, NodeDistanceInfo>,
  floorFilter: number | null,
): { node: GNode; score: number; reasonBadge: string; person?: Person; statusNote?: string }[] {
  const fLow = normalizeText(fragment);
  if (!fLow) return [];

  const tokens = fLow.split(' ').filter((t) => t.length >= 2 && !STOPWORDS.has(t));
  const matchedClusters = INTENT_CLUSTERS.filter((cl) =>
    cl.triggers.some((tr) => fLow.includes(tr)),
  );
  const wantsNearest = /\b(nearest|closest|near me|nearby|quickest)\b/.test(fLow);

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const personBoostByNode = new Map<string, { person: Person; score: number; statusNote: string }>();

  for (const p of people) {
    const pHay = normalizeText(`${p.name} ${p.title} ${p.role} ${p.department}`);
    let pScore = 0;
    if (fLow.includes(normalizeText(p.name))) pScore += 95;
    for (const tok of tokens) {
      if (tok.length >= 3 && pHay.includes(tok)) {
        pScore += normalizeText(p.name).split(' ').includes(tok) ? 45 : 22;
      }
    }
    if (pScore >= 35) {
      const targetId = p.target_node_id && nodeById.has(p.target_node_id) ? p.target_node_id : p.node_id;
      const moved = p.status === 'moved' && targetId !== p.node_id;
      const targetNode = nodeById.get(targetId);
      const statusText = moved
        ? `${p.name} temporarily moved from ${p.node_name} to ${targetNode?.name ?? targetId}${p.status_note ? ` (${p.status_note})` : ''}.`
        : `${p.name} (${p.title}) is ${p.status.toUpperCase()}${p.schedule ? ` · ${p.schedule}` : ''}${p.status_note ? ` · ${p.status_note}` : ''}.`;
      const prev = personBoostByNode.get(targetId);
      if (!prev || pScore > prev.score) {
        personBoostByNode.set(targetId, { person: p, score: pScore, statusNote: statusText });
      }
    }
  }

  const scored: {
    node: GNode;
    score: number;
    reasonBadge: string;
    person?: Person;
    statusNote?: string;
  }[] = [];

  for (const n of nodes) {
    if (!n.is_place && n.kind === 'corridor') continue;
    if (floorFilter !== null && n.level !== floorFilter) continue;

    const nName = normalizeText(n.name);
    const nHay = normalizeText(`${n.name} ${n.kind} ${n.category ?? ''} ${n.keywords} ${n.building_name}`);
    let score = 0;
    let reasonBadge = formatLevel(n.level);

    // Exact or phrase room match
    if (nName === fLow) {
      score += 120;
      reasonBadge = 'Exact Match';
    } else if (fLow.length >= 3 && nName.includes(fLow)) {
      score += 85;
      reasonBadge = 'Direct Match';
    } else if (nName.length >= 4 && fLow.includes(nName)) {
      score += 82;
      reasonBadge = 'Direct Match';
    }

    // Room numbers (e.g., "101", "204")
    const numMatches = fLow.match(/\b\d{2,4}[a-z]?\b/g) ?? [];
    for (const num of numMatches) {
      if (nName.split(' ').includes(num) || nName.endsWith(num)) {
        score += 90;
        reasonBadge = `Room #${num.toUpperCase()}`;
      }
    }

    // Token overlap
    for (const tok of tokens) {
      if (nName.split(' ').some((w) => w === tok || w.startsWith(tok))) {
        score += 32;
      } else if (nHay.includes(tok)) {
        score += 16;
      }
    }

    // Semantic Intent Cluster boost
    for (const cl of matchedClusters) {
      let clHit = false;
      if (cl.targetKinds?.includes(n.kind.toLowerCase())) {
        score += 52;
        clHit = true;
      }
      if (n.category && cl.targetCategories?.includes(n.category.toLowerCase())) {
        score += 38;
        clHit = true;
      }
      for (const term of cl.targetTerms) {
        if (nHay.includes(term)) {
          score += 28;
          clHit = true;
          break;
        }
      }
      if (clHit && reasonBadge === formatLevel(n.level)) {
        reasonBadge = cl.label;
      }
    }

    // Staff / Person boost
    const pBoost = personBoostByNode.get(n.id);
    if (pBoost) {
      score += pBoost.score;
      reasonBadge = `${pBoost.person.name}`;
    }

    if (score <= 0) continue;

    // Proximity tie-breaker (stronger when user asks for "nearest" / "washroom" / "lift")
    const dist = distances[n.id]?.distance_m;
    if (dist !== undefined && Number.isFinite(dist)) {
      const proximityWeight = wantsNearest || matchedClusters.some((c) => c.id === 'washroom') ? 28 : 8;
      score += Math.max(0, proximityWeight - dist * 0.18);
    }

    scored.push({
      node: n,
      score,
      reasonBadge,
      person: pBoost?.person,
      statusNote: pBoost?.statusNote,
    });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored;
}

function buildRouteUrl(
  slug: string,
  stops: GNode[],
  profile: RouteProfile,
  isEmergency = false,
): string {
  const params = new URLSearchParams();
  if (stops.length > 2) {
    params.set('stops', stops.map((s) => s.id).join(','));
  } else if (stops.length === 2) {
    params.set('from', stops[0].id);
    params.set('to', stops[1].id);
  }
  if (profile !== 'walk') params.set('profile', profile);
  if (isEmergency) params.set('emergency', '1');
  return `/v/${slug}/route?${params.toString()}`;
}

export function getConciergeStarterPrompts(
  venue: VenueDetail,
  nodes: GNode[],
  people: Person[],
): string[] {
  const prompts: string[] = [];
  const samplePerson = people[0];
  const places = nodes.filter((n) => n.is_place);

  if (venue.type === 'hospital') {
    prompts.push('I have a fever, which OPD should I visit?');
    prompts.push('Where do I pay my bill and get medicines?');
    prompts.push('Nearest wheelchair-accessible washroom');
  } else if (venue.type === 'campus') {
    prompts.push('Where can I pay fees or get certificates?');
    prompts.push('Nearest computer lab or library');
    prompts.push('I am hungry, take me to the cafeteria');
  } else {
    prompts.push('Where is the help desk or reception?');
    prompts.push('Nearest wheelchair washroom');
    prompts.push('Where can I grab coffee or food?');
  }

  if (samplePerson) {
    prompts.push(`Is ${samplePerson.name} available and where is their room?`);
  }

  if (places.length >= 3) {
    const a = places[0].name;
    const b = places[Math.min(1, places.length - 1)].name;
    const c = places[Math.min(2, places.length - 1)].name;
    if (a !== b && b !== c) {
      prompts.push(`Route me from ${a} to ${b} then ${c}`);
    }
  }

  return prompts.slice(0, 5);
}

export function answerVisitorConciergeQuery(opts: {
  query: string;
  venue: VenueDetail;
  graph: Graph;
  people: Person[];
  startNodeId: string | null;
}): ConciergeReply {
  const { query, venue, graph, people } = opts;
  const rawQ = query.trim();
  const qLow = normalizeText(rawQ);
  const profile = detectRequestedProfile(qLow);

  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  const startNode =
    (opts.startNodeId && nodeMap.get(opts.startNodeId)) ||
    (venue.entrance_node_id && nodeMap.get(venue.entrance_node_id)) ||
    graph.nodes.find((n) => n.kind.toLowerCase() === 'entrance') ||
    graph.nodes[0] ||
    null;

  const distances: Record<string, NodeDistanceInfo> = startNode
    ? computeDistancesFromNode(graph, startNode.id)
    : {};

  const closedCount = graph.edges.filter((e) => e.closed).length;
  const closureNotice =
    closedCount > 0
      ? `${closedCount} corridor/lift closure${closedCount > 1 ? 's are' : ' is'} currently active — routes automatically detour around blocked paths.`
      : null;

  const followUps = getConciergeStarterPrompts(venue, graph.nodes, people).slice(0, 3);

  if (!rawQ || !startNode) {
    return {
      id: `concierge-${Date.now()}`,
      headline: `Hi! I'm your ${venue.name} AI Concierge`,
      answer:
        'Ask me about any symptom, task, room number, faculty/doctor availability, wheelchair facilities, or multi-stop errands!',
      profile,
      closureNotice,
      primaryRoute: null,
      matches: [],
      followUpSuggestions: followUps,
    };
  }

  // 1. Check USN / Roll Number / Exam Seat allocation lookup if user typed an exam token
  const examRules = getVenueExamRules(venue.slug, graph.nodes);
  const tokensRaw = rawQ.split(/[\s,;:]+/).filter((t) => t.length >= 3);
  for (const tok of tokensRaw) {
    if (/\d/.test(tok)) {
      const hits = lookupExamOrEvent(tok, examRules);
      const hit = hits[0];
      const examNode = hit ? nodeMap.get(hit.rule.nodeId) : undefined;
      if (hit && examNode) {
        const d = distances[examNode.id]?.distance_m ?? null;
        const stops = startNode.id === examNode.id ? [startNode] : [startNode, examNode];
        const seatText = hit.computedSeat || hit.rule.seatHint || '';
        return {
          id: `concierge-${Date.now()}`,
          headline: `Exam Hall Found: ${examNode.name}`,
          answer: `${hit.rule.title} is assigned to ${examNode.name} on ${formatLevel(examNode.level)}${seatText ? ` · ${seatText}` : ''}.`,
          profile,
          closureNotice,
          primaryRoute:
            stops.length >= 2
              ? {
                  label: `Navigate to ${examNode.name}`,
                  url: buildRouteUrl(venue.slug, stops, profile),
                  profile,
                  distanceM: d !== null && Number.isFinite(d) ? Math.round(d) : undefined,
                  stops,
                  isMultiStop: false,
                }
              : null,
          matches: [
            {
              node: examNode,
              distanceM: d !== null && Number.isFinite(d) ? Math.round(d) : null,
              reasonBadge: hit.rule.title,
              statusNote: seatText || undefined,
            },
          ],
          followUpSuggestions: followUps,
        };
      }
    }
  }

  // 2. Check Multi-Stop Itinerary Chains ("A then B then C", "A -> B -> C")
  const hasChainSplitter = /\b(then|after that|and then|next to|followed by)\b|->|→/.test(rawQ.toLowerCase());
  if (hasChainSplitter) {
    // Strip leading "route me from" / "go from" and split into sequential clauses
    const cleanedChain = rawQ
      .replace(/^(?:please\s+)?(?:route|take|navigate|guide)\s+(?:me\s+)?/i, '')
      .replace(/^from\s+/i, '');

    let parts = cleanedChain
      .split(/\b(?:and\s+then|after\s+that|followed\s+by|then|finally)\b|->|→/i)
      .map((p) => p.trim())
      .filter(Boolean);

    // Also split "X to Y" inside the first segment if user wrote "Main Gate to Billing then Pharmacy"
    if (parts.length >= 2 && /\bto\b/i.test(parts[0])) {
      const firstSplit = parts[0].split(/\bto\b/i).map((s) => s.trim()).filter(Boolean);
      if (firstSplit.length === 2) {
        parts = [firstSplit[0], firstSplit[1], ...parts.slice(1)];
      }
    }

    const resolvedStops: GNode[] = [];
    const matchedCards: ConciergeMatchedSpot[] = [];
    for (const part of parts) {
      const cands = scoreNodeForFragment(part, graph.nodes, people, distances, null);
      if (cands[0]) {
        const picked = cands[0];
        if (resolvedStops[resolvedStops.length - 1]?.id !== picked.node.id) {
          resolvedStops.push(picked.node);
          const d = distances[picked.node.id]?.distance_m;
          matchedCards.push({
            node: picked.node,
            person: picked.person,
            distanceM: d !== undefined && Number.isFinite(d) ? Math.round(d) : null,
            reasonBadge: `Stop ${resolvedStops.length}`,
            statusNote: picked.statusNote,
          });
        }
      }
    }

    if (resolvedStops.length >= 2) {
      const fullChain =
        resolvedStops[0].id === startNode.id ? resolvedStops : [startNode, ...resolvedStops];
      const chainNames = fullChain.map((n) => n.name).join(' → ');
      return {
        id: `concierge-${Date.now()}`,
        headline: `${fullChain.length}-Stop Smart Itinerary Ready`,
        answer: `I mapped your multi-stop route: ${chainNames}${profile !== 'walk' ? ` (${profile} accessible mode)` : ''}.`,
        profile,
        closureNotice,
        primaryRoute: {
          label: `Start ${fullChain.length}-Stop Route`,
          url: buildRouteUrl(venue.slug, fullChain, profile),
          profile,
          stops: fullChain,
          isMultiStop: fullChain.length > 2,
        },
        matches: matchedCards,
        followUpSuggestions: followUps,
      };
    }
  }

  // 3. Single-Intent Semantic Search (Tasks, Symptoms, Facilities, Staff, Rooms)
  const floorFilter = detectFloorConstraint(qLow, startNode.level);
  let ranked = scoreNodeForFragment(rawQ, graph.nodes, people, distances, floorFilter);
  let relaxedFloor = false;
  if (ranked.length === 0 && floorFilter !== null) {
    ranked = scoreNodeForFragment(rawQ, graph.nodes, people, distances, null);
    relaxedFloor = ranked.length > 0;
  }

  if (ranked.length === 0) {
    // Fallback: offer top nearest landmark destinations
    const fallbackPlaces = graph.nodes
      .filter((n) => n.is_place && n.id !== startNode.id)
      .slice(0, 3);
    return {
      id: `concierge-${Date.now()}`,
      headline: 'Let me help you find the closest match',
      answer: `I didn't find an exact match for "${rawQ}", so here are popular destinations from ${startNode.name}. You can also ask by room number, doctor/staff name, or task (like "fees", "washroom", or "pharmacy").`,
      profile,
      closureNotice,
      primaryRoute:
        fallbackPlaces[0]
          ? {
              label: `Directions to ${fallbackPlaces[0].name}`,
              url: buildRouteUrl(venue.slug, [startNode, fallbackPlaces[0]], profile),
              profile,
              stops: [startNode, fallbackPlaces[0]],
              isMultiStop: false,
            }
          : null,
      matches: fallbackPlaces.map((n) => {
        const d = distances[n.id]?.distance_m;
        return {
          node: n,
          distanceM: d !== undefined && Number.isFinite(d) ? Math.round(d) : null,
          reasonBadge: formatLevel(n.level),
        };
      }),
      followUpSuggestions: followUps,
    };
  }

  const best = ranked[0];
  const bestDist = distances[best.node.id]?.distance_m;
  const finiteDist = bestDist !== undefined && Number.isFinite(bestDist) ? Math.round(bestDist) : null;
  const opStatus = getFacilityOperatingStatus(best.node);
  const isEmergencyIntent = INTENT_CLUSTERS.find((c) => c.id === 'emergency')?.triggers.some((t) =>
    qLow.includes(t),
  );

  const stops = startNode.id === best.node.id ? [startNode] : [startNode, best.node];
  const distSentence =
    finiteDist !== null
      ? `It is ~${finiteDist}m (~${estimateWalkSteps(finiteDist)} steps) from ${startNode.name}.`
      : startNode.id === best.node.id
        ? `You are already at ${best.node.name}!`
        : `Located on ${formatLevel(best.node.level)} (${best.node.building_name || venue.name}).`;

  const floorRelaxNote = relaxedFloor
    ? ` (None found on ${formatLevel(floorFilter!)}, showing closest match on ${formatLevel(best.node.level)}.)`
    : '';

  const statusSentence = best.statusNote
    ? ` ${best.statusNote}`
    : opStatus
      ? ` Status: ${opStatus.label}.`
      : '';

  return {
    id: `concierge-${Date.now()}`,
    headline: best.person
      ? `${best.person.name} → ${best.node.name}`
      : `Recommended: ${best.node.name} (${formatLevel(best.node.level)})`,
    answer: `${best.node.name} on ${formatLevel(best.node.level)} is your best match.${floorRelaxNote} ${distSentence}${statusSentence}`,
    profile,
    closureNotice,
    primaryRoute:
      stops.length >= 2
        ? {
            label: isEmergencyIntent
              ? `Emergency Route to ${best.node.name}`
              : `Start Route to ${best.node.name}`,
            url: buildRouteUrl(venue.slug, stops, profile, Boolean(isEmergencyIntent)),
            profile,
            distanceM: finiteDist ?? undefined,
            stops,
            isMultiStop: false,
            isEmergency: Boolean(isEmergencyIntent),
          }
        : null,
    matches: ranked.slice(0, 4).map((item) => {
      const d = distances[item.node.id]?.distance_m;
      return {
        node: item.node,
        person: item.person,
        distanceM: d !== undefined && Number.isFinite(d) ? Math.round(d) : null,
        reasonBadge: item.reasonBadge,
        statusNote: item.statusNote,
      };
    }),
    followUpSuggestions: followUps,
  };
}
