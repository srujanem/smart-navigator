import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Flag,
  Loader2,
  MapPin,
  X,
} from 'lucide-react';
import {
  downscaleReportPhotoToDataUrl,
  submitVisitorCrowdReport,
  type CrowdIssueType,
} from '../lib/crowdReportsStore';
import { formatLevel } from '../lib/locationStore';
import type { GNode } from '../lib/types';

const ISSUE_CHOICES: {
  type: CrowdIssueType;
  emoji: string;
  title: string;
  subtitle: string;
}[] = [
  {
    type: 'corridor_blocked',
    emoji: '🚧',
    title: 'Corridor / Path Blocked',
    subtitle: 'Cleaning, renovation, or locked door',
  },
  {
    type: 'lift_broken',
    emoji: '🛗',
    title: 'Lift / Elevator Out of Order',
    subtitle: 'Reroute wheelchair users to working shaft',
  },
  {
    type: 'room_renamed',
    emoji: '🏷️',
    title: 'Room Sign / Name Changed',
    subtitle: 'Suggest the updated room number or title',
  },
  {
    type: 'missing_photo',
    emoji: '📷',
    title: 'Contribute / Fix Spot Photo',
    subtitle: 'Snap a clear photo of this doorway or hallway',
  },
  {
    type: 'other',
    emoji: '💬',
    title: 'Other Map Issue',
    subtitle: 'Share quick navigation feedback with admin',
  },
];

interface ReportMapIssueModalProps {
  open: boolean;
  onClose: () => void;
  slug: string;
  venueName: string;
  nodes: GNode[];
  defaultNodeId: string;
  defaultNextNodeId?: string | null;
}

export const ReportMapIssueModal: React.FC<ReportMapIssueModalProps> = ({
  open,
  onClose,
  slug,
  venueName,
  nodes,
  defaultNodeId,
  defaultNextNodeId = null,
}) => {
  const photoInputRef = useRef<HTMLInputElement>(null);
  const [selectedNodeId, setSelectedNodeId] = useState(defaultNodeId);
  const [issueType, setIssueType] = useState<CrowdIssueType>('corridor_blocked');
  const [suggestedName, setSuggestedName] = useState('');
  const [note, setNote] = useState('');
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setSelectedNodeId(defaultNodeId || nodes[0]?.id || '');
    setIssueType('corridor_blocked');
    setSuggestedName('');
    setNote('');
    setPhotoDataUrl(null);
    setSubmitted(false);
    setErrMsg(null);
  }, [open, defaultNodeId, nodes]);

  if (!open) return null;

  const activeNode =
    nodes.find((n) => n.id === selectedNodeId) ??
    nodes.find((n) => n.id === defaultNodeId) ??
    nodes[0] ??
    null;

  const handleAttachPhoto = async (file: File | undefined) => {
    if (!file) return;
    setErrMsg(null);
    try {
      const dataUrl = await downscaleReportPhotoToDataUrl(file);
      setPhotoDataUrl(dataUrl);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Could not attach image.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeNode) return;
    if (issueType === 'room_renamed' && !suggestedName.trim()) {
      setErrMsg('Please enter the new room name shown on the door sign.');
      return;
    }
    if (issueType === 'missing_photo' && !photoDataUrl) {
      setErrMsg('Please attach a photo of this spot so the admin can approve it.');
      return;
    }

    setSubmitting(true);
    setErrMsg(null);
    try {
      await submitVisitorCrowdReport(slug, {
        node_id: activeNode.id,
        node_name: activeNode.name,
        next_node_id:
          activeNode.id === defaultNodeId ? defaultNextNodeId : null,
        level: activeNode.level,
        issue_type: issueType,
        suggested_name: issueType === 'room_renamed' ? suggestedName.trim() : undefined,
        note: note.trim(),
        photo_data_url: photoDataUrl,
      });
      setSubmitted(true);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Could not submit report.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/75 p-0 sm:p-4 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg overflow-hidden rounded-t-3xl sm:rounded-3xl bg-white shadow-2xl ring-1 ring-slate-200"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 bg-gradient-to-r from-slate-950 via-slate-900 to-amber-950 px-4 py-3.5 text-white">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-amber-400/20 text-amber-300 ring-1 ring-amber-400/40">
              <Flag className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-extrabold truncate">
                Report Live Map Issue
              </h2>
              <p className="text-[11px] text-slate-300 truncate">{venueName}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-white/10 p-2 text-slate-300 hover:bg-white/20 hover:text-white"
            aria-label="Close report dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {submitted ? (
          <div className="p-6 text-center space-y-3">
            <CheckCircle2 className="h-12 w-12 text-emerald-500 mx-auto" />
            <h3 className="text-base font-extrabold text-slate-950">
              Thank You! Report Sent to Venue Admin
            </h3>
            <p className="text-xs text-slate-600 max-w-sm mx-auto leading-relaxed">
              Your report for <strong>{activeNode?.name}</strong> is now in the live Admin Inbox.
              Once approved in 1 click, visitor routes and room signs update immediately.
            </p>
            <button
              type="button"
              onClick={onClose}
              className="btn-primary text-xs px-5 py-2.5 mx-auto"
            >
              Done
            </button>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="p-4 space-y-3.5 max-h-[82dvh] overflow-y-auto">
            {errMsg && (
              <div className="flex items-center gap-2 rounded-xl bg-rose-50 px-3 py-2 text-xs font-bold text-rose-800 ring-1 ring-rose-200">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{errMsg}</span>
              </div>
            )}

            {/* Location Picker */}
            <div>
              <label className="label flex items-center gap-1">
                <MapPin className="h-3.5 w-3.5 text-indigo-600" />
                Where is the issue?
              </label>
              <select
                value={activeNode?.id || ''}
                onChange={(e) => setSelectedNodeId(e.target.value)}
                className="input py-2 text-xs font-bold"
              >
                {nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name} ({formatLevel(n.level)})
                  </option>
                ))}
              </select>
            </div>

            {/* Issue Type Grid */}
            <div className="space-y-1.5">
              <label className="label">What happened?</label>
              <div className="grid grid-cols-1 gap-1.5">
                {ISSUE_CHOICES.map((ch) => {
                  const active = issueType === ch.type;
                  return (
                    <button
                      key={ch.type}
                      type="button"
                      onClick={() => setIssueType(ch.type)}
                      className={`flex items-center gap-2.5 rounded-2xl px-3 py-2 text-left ring-1 transition ${
                        active
                          ? 'bg-indigo-50 ring-2 ring-indigo-600'
                          : 'bg-slate-50 ring-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      <span className="text-lg shrink-0">{ch.emoji}</span>
                      <div className="min-w-0">
                        <div className="text-xs font-extrabold text-slate-900">{ch.title}</div>
                        <div className="text-[11px] text-slate-500 truncate">{ch.subtitle}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {issueType === 'room_renamed' && (
              <div>
                <label className="label">New Room Name on Door Sign</label>
                <input
                  type="text"
                  value={suggestedName}
                  onChange={(e) => setSuggestedName(e.target.value)}
                  placeholder="e.g. AI Research Lab 204"
                  className="input py-2 text-xs font-bold"
                />
              </div>
            )}

            <div>
              <label className="label">Short Note (Optional)</label>
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="e.g. East elevator under maintenance until 4 PM..."
                className="input py-2 text-xs"
              />
            </div>

            {/* Optional Photo Evidence / Contribution */}
            <div className="flex items-center justify-between gap-2 rounded-2xl bg-slate-50 p-2.5 ring-1 ring-slate-200">
              <input
                ref={photoInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => {
                  void handleAttachPhoto(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              {photoDataUrl ? (
                <div className="flex items-center gap-2.5 min-w-0">
                  <img
                    src={photoDataUrl}
                    alt="Report preview"
                    className="h-12 w-16 rounded-xl object-cover ring-1 ring-slate-300 shrink-0"
                  />
                  <div className="text-xs font-bold text-emerald-700 truncate">
                    Photo attached
                  </div>
                </div>
              ) : (
                <div className="text-xs text-slate-600">
                  {issueType === 'missing_photo'
                    ? 'Required: attach a clear doorway/hallway photo'
                    : 'Optional: attach a quick photo'}
                </div>
              )}

              <div className="flex items-center gap-1.5 shrink-0">
                {photoDataUrl && (
                  <button
                    type="button"
                    onClick={() => setPhotoDataUrl(null)}
                    className="rounded-xl bg-white px-2.5 py-1.5 text-[11px] font-bold text-rose-600 ring-1 ring-rose-200"
                  >
                    Remove
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => photoInputRef.current?.click()}
                  className="inline-flex items-center gap-1 rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800"
                >
                  <Camera className="h-3.5 w-3.5 text-cyan-400" />
                  <span>{photoDataUrl ? 'Retake' : 'Add Photo'}</span>
                </button>
              </div>
            </div>

            {/* Submit */}
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl bg-slate-100 px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-200"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !activeNode}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-amber-500 to-rose-600 px-4 py-2 text-xs font-extrabold text-white shadow-sm hover:from-amber-400 hover:to-rose-500 disabled:opacity-50"
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Flag className="h-3.5 w-3.5" />
                )}
                <span>Send Report</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
