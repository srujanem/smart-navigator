import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Accessibility,
  AlertTriangle,
  ArrowRight,
  Bot,
  MapPin,
  Mic,
  MicOff,
  Navigation,
  Send,
  Sparkles,
  User,
  X,
} from 'lucide-react';
import {
  answerVisitorConciergeQuery,
  getConciergeStarterPrompts,
  type ConciergeReply,
} from '../lib/aiConcierge';
import { formatLevel } from '../lib/locationStore';
import type { GNode, Graph, Person, VenueDetail } from '../lib/types';

interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  userText?: string;
  reply?: ConciergeReply;
}

interface SpeechRecLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((ev: { results: { 0: { 0: { transcript: string } } } }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function getSpeechCtor(): (new () => SpeechRecLike) | null {
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecLike;
    webkitSpeechRecognition?: new () => SpeechRecLike;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

interface AiConciergeModalProps {
  open: boolean;
  onClose: () => void;
  venue: VenueDetail;
  graph: Graph;
  people: Person[];
  currentStartNodeId: string | null;
}

export const AiConciergeModal: React.FC<AiConciergeModalProps> = ({
  open,
  onClose,
  venue,
  graph,
  people,
  currentStartNodeId,
}) => {
  const navigate = useNavigate();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [input, setInput] = useState('');
  const [listening, setListening] = useState(false);

  const starterPrompts = useMemo(
    () => getConciergeStarterPrompts(venue, graph.nodes, people),
    [venue, graph.nodes, people],
  );

  const welcomeReply = useMemo(
    () =>
      answerVisitorConciergeQuery({
        query: '',
        venue,
        graph,
        people,
        startNodeId: currentStartNodeId,
      }),
    [venue, graph, people, currentStartNodeId],
  );

  const [turns, setTurns] = useState<ChatTurn[]>(() => [
    { id: 'welcome', role: 'assistant', reply: welcomeReply },
  ]);

  useEffect(() => {
    if (!open) return;
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [turns, open]);

  if (!open) return null;

  const startNode: GNode | null =
    graph.nodes.find((n) => n.id === currentStartNodeId) ||
    graph.nodes.find((n) => n.id === venue.entrance_node_id) ||
    graph.nodes[0] ||
    null;

  const submitQuery = (rawText: string) => {
    const clean = rawText.trim();
    if (!clean) return;
    const reply = answerVisitorConciergeQuery({
      query: clean,
      venue,
      graph,
      people,
      startNodeId: startNode?.id ?? null,
    });
    setTurns((prev) => [
      ...prev,
      { id: `u-${Date.now()}`, role: 'user', userText: clean },
      { id: reply.id, role: 'assistant', reply },
    ]);
    setInput('');
  };

  const toggleVoiceInput = () => {
    const Ctor = getSpeechCtor();
    if (!Ctor) return;
    if (listening) {
      setListening(false);
      return;
    }
    try {
      const rec = new Ctor();
      rec.lang = 'en-IN';
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      setListening(true);
      rec.onresult = (ev) => {
        const spoken = ev.results?.[0]?.[0]?.transcript || '';
        setListening(false);
        if (spoken.trim()) {
          submitQuery(spoken.trim());
        }
      };
      rec.onerror = () => setListening(false);
      rec.onend = () => setListening(false);
      rec.start();
    } catch {
      setListening(false);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/75 p-0 sm:p-4 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex h-[88dvh] sm:h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl sm:rounded-3xl bg-white shadow-2xl ring-1 ring-slate-200"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 bg-gradient-to-r from-slate-950 via-indigo-950 to-cyan-950 px-4 py-3.5 text-white">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-cyan-400 to-indigo-600 text-white shadow-md">
              <Bot className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h2 className="text-sm sm:text-base font-extrabold truncate">
                  Ask Navigator AI Concierge
                </h2>
                <span className="rounded-full bg-cyan-400/20 px-2 py-0.5 text-[10px] font-extrabold text-cyan-300 ring-1 ring-cyan-400/30">
                  Instant
                </span>
              </div>
              <p className="text-[11px] text-slate-300 truncate">
                {venue.name} · Starting from{' '}
                <strong className="text-cyan-300">{startNode?.name || 'Main Entrance'}</strong>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-white/10 p-2 text-slate-300 hover:bg-white/20 hover:text-white"
            aria-label="Close AI Concierge"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Conversation Stream */}
        <div ref={scrollRef} className="flex-1 overflow-y-auto bg-slate-50 p-3.5 sm:p-4 space-y-3.5">
          {turns.map((turn) => {
            if (turn.role === 'user') {
              return (
                <div key={turn.id} className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-indigo-600 px-3.5 py-2.5 text-xs sm:text-sm font-semibold text-white shadow-sm">
                    {turn.userText}
                  </div>
                </div>
              );
            }

            const r = turn.reply!;
            return (
              <div key={turn.id} className="flex items-start gap-2.5">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-indigo-100 text-indigo-700 mt-0.5">
                  <Sparkles className="h-3.5 w-3.5" />
                </div>
                <div className="min-w-0 flex-1 space-y-2.5">
                  <div className="rounded-2xl rounded-tl-sm bg-white p-3.5 shadow-sm ring-1 ring-slate-200/90 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="text-xs sm:text-sm font-extrabold text-slate-900">
                        {r.headline}
                      </div>
                      {r.profile !== 'walk' && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-cyan-50 px-2 py-0.5 text-[10px] font-extrabold text-cyan-800 ring-1 ring-cyan-200">
                          <Accessibility className="h-3 w-3" />
                          {r.profile === 'wheelchair' ? 'Step-Free Lift Mode' : 'Stretcher Mode'}
                        </span>
                      )}
                    </div>

                    <p className="text-xs text-slate-600 leading-relaxed">{r.answer}</p>

                    {r.closureNotice && (
                      <div className="flex items-start gap-1.5 rounded-xl bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-900 ring-1 ring-amber-200">
                        <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0 mt-0.5" />
                        <span>{r.closureNotice}</span>
                      </div>
                    )}

                    {/* Primary 1-Tap Route CTA */}
                    {r.primaryRoute && (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          navigate(r.primaryRoute!.url);
                        }}
                        className={`w-full flex items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-xs font-extrabold text-white shadow-sm transition ${
                          r.primaryRoute.isEmergency
                            ? 'bg-rose-600 hover:bg-rose-500'
                            : 'bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500'
                        }`}
                      >
                        <span className="flex items-center gap-2 truncate">
                          <Navigation className="h-3.5 w-3.5 shrink-0" />
                          <span className="truncate">{r.primaryRoute.label}</span>
                        </span>
                        <span className="flex items-center gap-1 shrink-0 text-[11px] bg-white/15 px-2 py-0.5 rounded-lg">
                          {r.primaryRoute.distanceM !== undefined && (
                            <span>{r.primaryRoute.distanceM}m</span>
                          )}
                          <ArrowRight className="h-3 w-3" />
                        </span>
                      </button>
                    )}

                    {/* Matched Room / Staff Cards */}
                    {r.matches.length > 0 && (
                      <div className="space-y-1.5 pt-1">
                        {r.matches.map((m) => (
                          <div
                            key={`${r.id}-${m.node.id}`}
                            className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 ring-1 ring-slate-200/80"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                {m.person ? (
                                  <User className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
                                ) : (
                                  <MapPin className="h-3.5 w-3.5 text-cyan-600 shrink-0" />
                                )}
                                <span className="text-xs font-bold text-slate-900 truncate">
                                  {m.node.name}
                                </span>
                                <span className="rounded-full bg-indigo-50 px-1.5 py-0.2 text-[10px] font-bold text-indigo-700 shrink-0">
                                  {m.reasonBadge}
                                </span>
                              </div>
                              <div className="text-[10px] text-slate-500 truncate mt-0.5">
                                {formatLevel(m.node.level)}
                                {m.node.building_name ? ` · ${m.node.building_name}` : ''}
                                {m.distanceM !== null ? ` · ~${m.distanceM}m` : ''}
                              </div>
                            </div>

                            {startNode && startNode.id !== m.node.id && (
                              <button
                                type="button"
                                onClick={() => {
                                  onClose();
                                  const qs = new URLSearchParams({
                                    from: startNode.id,
                                    to: m.node.id,
                                  });
                                  if (r.profile !== 'walk') qs.set('profile', r.profile);
                                  navigate(`/v/${venue.slug}/route?${qs.toString()}`);
                                }}
                                className="shrink-0 rounded-lg bg-white px-2.5 py-1 text-[11px] font-extrabold text-indigo-700 ring-1 ring-indigo-200 hover:bg-indigo-50"
                              >
                                Route →
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Starter / Quick Prompt Chips */}
        <div className="border-t border-slate-200 bg-white px-3.5 pt-2.5">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-2">
            {starterPrompts.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => submitQuery(p)}
                className="shrink-0 rounded-full bg-slate-100 px-3 py-1 text-[11px] font-bold text-slate-700 ring-1 ring-slate-200/80 hover:bg-indigo-50 hover:text-indigo-700 transition"
              >
                {p}
              </button>
            ))}
          </div>
        </div>

        {/* Input Bar */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submitQuery(input);
          }}
          className="flex items-center gap-2 bg-white px-3.5 pb-3.5 pt-1"
        >
          {getSpeechCtor() && (
            <button
              type="button"
              onClick={toggleVoiceInput}
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ring-1 transition ${
                listening
                  ? 'bg-rose-600 text-white ring-rose-600 animate-pulse'
                  : 'bg-slate-100 text-slate-700 ring-slate-200 hover:bg-slate-200'
              }`}
              title="Speak your question"
              aria-label="Speak your question"
            >
              {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </button>
          )}
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder='Ask anything (e.g. "Pay fees", "Dr. Rao", "Gate to Lab then Cafe")...'
            className="input flex-1 py-2.5 text-xs sm:text-sm"
          />
          <button
            type="submit"
            disabled={!input.trim()}
            className="flex h-10 px-4 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 text-xs font-extrabold text-white shadow-sm hover:from-indigo-500 hover:to-cyan-500 disabled:opacity-45"
          >
            <Send className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Ask</span>
          </button>
        </form>
      </div>
    </div>
  );
};
