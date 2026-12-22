import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  LogOut,
  Mail,
  MailOpen,
  PenSquare,
  RefreshCw,
  Reply,
  Search,
  Send,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  GmailAuthError,
  createGmailDraft,
  deleteGmailMessagePermanently,
  getGmailMessage,
  listGmailMessages,
  modifyGmailLabels,
  sendGmailMessage,
  trashGmailMessage,
  type GmailFolder,
  type GmailMessageDetail,
  type GmailMessageSummary,
} from '../lib/gmailApi';

import type { GmailVoiceCommand } from '../../shared/types';

interface GmailPanelProps {
  open: boolean;
  gmailUser: User | null;
  gmailToken: string | null;
  isSigningIn: boolean;
  authNotice: string | null;
  voiceCommand?: GmailVoiceCommand | null;
  onVoiceCommandHandled?: (id: number) => void;
  onSpeak?: (text: string) => void;
  onSignIn: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onTokenExpired: (message: string) => void;
  onClose: () => void;
  onAskMonday: (prompt: string) => void;
}

type PendingGmailConfirm =
  | {
      kind: 'send';
      to: string;
      subject: string;
      body: string;
      threadId?: string;
    }
  | {
      kind: 'trash';
      message: GmailMessageSummary;
    }
  | {
      kind: 'delete';
      message: GmailMessageSummary;
    };

const FOLDERS: Array<{ id: GmailFolder; label: string }> = [
  { id: 'INBOX', label: 'Inbox' },
  { id: 'STARRED', label: 'Starred' },
  { id: 'SENT', label: 'Sent' },
  { id: 'DRAFT', label: 'Drafts' },
  { id: 'TRASH', label: 'Trash' },
];

function extractSenderLabel(from: string): string {
  const match = /^"?([^"<]+)"?\s*<.+>$/.exec(from.trim());
  return (match ? match[1] : from).trim();
}

function formatDateShort(raw: string, internalDate: number): string {
  const d = internalDate > 0 ? new Date(internalDate) : new Date(raw);
  if (Number.isNaN(d.getTime())) return raw.slice(0, 12);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function GmailPanel(props: GmailPanelProps) {
  const { open, gmailUser, gmailToken, isSigningIn, authNotice } = props;

  const [folder, setFolder] = useState<GmailFolder>('INBOX');
  const [searchDraft, setSearchDraft] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [messages, setMessages] = useState<GmailMessageSummary[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [selected, setSelected] = useState<GmailMessageDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [actionMsg, setActionMsg] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  const [composing, setComposing] = useState(false);
  const [draftTo, setDraftTo] = useState('');
  const [draftSubject, setDraftSubject] = useState('');
  const [draftBody, setDraftBody] = useState('');
  const [draftThreadId, setDraftThreadId] = useState<string | undefined>(undefined);

  const [confirmState, setConfirmState] = useState<PendingGmailConfirm | null>(null);

  const handleApiError = useCallback(
    (err: unknown, fallback: string) => {
      if (err instanceof GmailAuthError) {
        props.onTokenExpired(err.message);
        return;
      }
      const msg = err instanceof Error ? err.message : fallback;
      setActionMsg({ text: msg, tone: 'err' });
      setListError(msg);
    },
    [props]
  );

  const fetchList = useCallback(
    async (targetFolder: GmailFolder, query: string) => {
      if (!gmailToken) return;
      setLoadingList(true);
      setListError(null);
      try {
        const items = await listGmailMessages(gmailToken, {
          folder: targetFolder,
          query,
          maxResults: 20,
        });
        setMessages(items);
      } catch (err) {
        if (err instanceof GmailAuthError) {
          props.onTokenExpired(err.message);
        } else {
          setListError(err instanceof Error ? err.message : 'Failed to load Gmail messages.');
        }
      } finally {
        setLoadingList(false);
      }
    },
    [gmailToken, props]
  );

  useEffect(() => {
    if (open && gmailToken) {
      void fetchList(folder, activeQuery);
    }
  }, [activeQuery, fetchList, folder, gmailToken, open]);

  // Reset transient views when disconnected
  useEffect(() => {
    if (!gmailToken) {
      setMessages([]);
      setSelected(null);
      setComposing(false);
      setConfirmState(null);
      setListError(null);
    }
  }, [gmailToken]);

  // Execute voice commands routed from App.tsx (always keeps explicit confirm modal for send/trash/delete)
  const { voiceCommand, onVoiceCommandHandled, onSpeak } = props;
  useEffect(() => {
    if (!open || !voiceCommand) return;
    if (!gmailToken) {
      onSpeak?.('Sign in to Google in the Gmail panel first, boss—then I can read and draft everything by voice.');
      onVoiceCommandHandled?.(voiceCommand.id);
      return;
    }

    const run = async () => {
      try {
        switch (voiceCommand.kind) {
          case 'inbox':
          case 'starred':
          case 'sent':
          case 'drafts':
          case 'unread': {
            const targetFolder: GmailFolder =
              voiceCommand.kind === 'starred'
                ? 'STARRED'
                : voiceCommand.kind === 'sent'
                ? 'SENT'
                : voiceCommand.kind === 'drafts'
                ? 'DRAFT'
                : 'INBOX';
            const q = voiceCommand.kind === 'unread' ? 'is:unread' : '';
            setSelected(null);
            setComposing(false);
            setFolder(targetFolder);
            setSearchDraft(q);
            setActiveQuery(q);
            const items = await listGmailMessages(gmailToken, { folder: targetFolder, query: q, maxResults: 10 });
            setMessages(items);
            if (items.length === 0) {
              onSpeak?.(
                voiceCommand.kind === 'unread'
                  ? 'Inbox zero for unread messages, boss. Impressive.'
                  : `Nothing in your ${targetFolder.toLowerCase()} folder right now, boss.`
              );
            } else {
              const top = items.slice(0, 3).map((m, idx) => `${idx + 1}: from ${extractSenderLabel(m.from)}, ${m.subject}`).join('. ');
              const label = voiceCommand.kind === 'unread' ? 'unread emails' : `messages in ${targetFolder.toLowerCase()}`;
              onSpeak?.(`You have ${items.length} ${label}, boss. ${top}. Say read email 1 to hear more.`);
            }
            break;
          }
          case 'search': {
            const q = voiceCommand.query || '';
            setSelected(null);
            setComposing(false);
            setFolder('INBOX');
            setSearchDraft(q);
            setActiveQuery(q);
            const items = await listGmailMessages(gmailToken, { folder: 'INBOX', query: q, maxResults: 10 });
            setMessages(items);
            onSpeak?.(
              items.length === 0
                ? `No emails matched ${q}, boss.`
                : `Found ${items.length} emails matching ${q}. Top one is from ${extractSenderLabel(items[0].from)}: ${items[0].subject}.`
            );
            break;
          }
          case 'read-index': {
            const idx = voiceCommand.index ?? 0;
            const list = messages.length > 0 ? messages : await listGmailMessages(gmailToken, { folder, query: activeQuery, maxResults: 10 });
            const target = list[idx];
            if (!target) {
              onSpeak?.(`I couldn't find email number ${idx + 1}, boss.`);
              break;
            }
            setComposing(false);
            const detail = await getGmailMessage(gmailToken, target.id);
            setSelected(detail);
            if (detail.unread) {
              await modifyGmailLabels(gmailToken, detail.id, [], ['UNREAD']);
              setMessages((prev) => prev.map((m) => (m.id === detail.id ? { ...m, unread: false } : m)));
            }
            const spokenBody = detail.bodyText.replace(/\s+/g, ' ').trim().slice(0, 420);
            onSpeak?.(`From ${extractSenderLabel(detail.from)}. Subject: ${detail.subject}. ${spokenBody || detail.snippet}`);
            break;
          }
          case 'compose': {
            setSelected(null);
            setDraftTo(voiceCommand.to || '');
            setDraftSubject(voiceCommand.subject || '');
            setDraftBody(voiceCommand.body || '');
            setDraftThreadId(undefined);
            setComposing(true);
            onSpeak?.(
              voiceCommand.to
                ? `Draft staged for ${voiceCommand.to}, boss. Review it on screen before hitting send.`
                : 'Composer is open on screen, boss.'
            );
            break;
          }
          case 'reply': {
            if (!selected) {
              onSpeak?.('Open an email first so I know who we are replying to, boss.');
              break;
            }
            const addrMatch = /<([^>]+)>/.exec(selected.from);
            setDraftTo((addrMatch ? addrMatch[1] : selected.from).trim());
            setDraftSubject(selected.subject.toLowerCase().startsWith('re:') ? selected.subject : `Re: ${selected.subject}`);
            setDraftBody(
              `${voiceCommand.body || ''}\n\n--- On ${selected.date}, ${selected.from} wrote ---\n${selected.bodyText.slice(0, 600)}`
            );
            setDraftThreadId(selected.threadId);
            setComposing(true);
            onSpeak?.('Reply draft is ready for your approval on screen, boss. I never send without your click.');
            break;
          }
          case 'star-index': {
            const target = selected || messages[voiceCommand.index ?? 0];
            if (!target) {
              onSpeak?.('No email selected to star, boss.');
              break;
            }
            await modifyGmailLabels(gmailToken, target.id, target.starred ? [] : ['STARRED'], target.starred ? ['STARRED'] : []);
            const nextStar = !target.starred;
            setMessages((prev) => prev.map((m) => (m.id === target.id ? { ...m, starred: nextStar } : m)));
            setSelected((prev) => (prev && prev.id === target.id ? { ...prev, starred: nextStar } : prev));
            onSpeak?.(nextStar ? `Starred ${target.subject}, boss.` : `Removed star from ${target.subject}.`);
            break;
          }
          case 'trash-index': {
            const target = selected || messages[voiceCommand.index ?? 0];
            if (!target) {
              onSpeak?.('No email selected to move to Trash, boss.');
              break;
            }
            // Explicit confirmation modal is mandatory — never silent trash!
            setConfirmState({ kind: 'trash', message: target });
            onSpeak?.(`Staged confirmation to trash "${target.subject}", boss. Tap confirm if you want it gone.`);
            break;
          }
        }
      } catch (err) {
        if (err instanceof GmailAuthError) {
          props.onTokenExpired(err.message);
        } else {
          setActionMsg({ text: err instanceof Error ? err.message : 'Gmail voice command failed.', tone: 'err' });
        }
      } finally {
        onVoiceCommandHandled?.(voiceCommand.id);
      }
    };

    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceCommand?.id, open, gmailToken]);

  if (!open) return null;

  const openMessage = async (summary: GmailMessageSummary) => {
    if (!gmailToken) return;
    setComposing(false);
    setActionMsg(null);
    setLoadingDetail(true);
    try {
      const detail = await getGmailMessage(gmailToken, summary.id);
      setSelected(detail);
      if (detail.unread) {
        await modifyGmailLabels(gmailToken, detail.id, [], ['UNREAD']);
        setSelected({ ...detail, unread: false, labelIds: detail.labelIds.filter((l) => l !== 'UNREAD') });
        setMessages((prev) =>
          prev.map((m) => (m.id === detail.id ? { ...m, unread: false } : m))
        );
      }
    } catch (err) {
      handleApiError(err, 'Could not open email.');
    } finally {
      setLoadingDetail(false);
    }
  };

  const toggleStar = async (msg: GmailMessageSummary) => {
    if (!gmailToken || busyAction) return;
    setBusyAction(true);
    setActionMsg(null);
    try {
      if (msg.starred) {
        await modifyGmailLabels(gmailToken, msg.id, [], ['STARRED']);
      } else {
        await modifyGmailLabels(gmailToken, msg.id, ['STARRED'], []);
      }
      const nextStar = !msg.starred;
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, starred: nextStar } : m)));
      setSelected((prev) => (prev && prev.id === msg.id ? { ...prev, starred: nextStar } : prev));
    } catch (err) {
      handleApiError(err, 'Failed to update star status.');
    } finally {
      setBusyAction(false);
    }
  };

  const toggleUnread = async (msg: GmailMessageDetail) => {
    if (!gmailToken || busyAction) return;
    setBusyAction(true);
    setActionMsg(null);
    try {
      if (msg.unread) {
        await modifyGmailLabels(gmailToken, msg.id, [], ['UNREAD']);
      } else {
        await modifyGmailLabels(gmailToken, msg.id, ['UNREAD'], []);
      }
      const nextUnread = !msg.unread;
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, unread: nextUnread } : m)));
      setSelected((prev) => (prev && prev.id === msg.id ? { ...prev, unread: nextUnread } : prev));
    } catch (err) {
      handleApiError(err, 'Failed to update read status.');
    } finally {
      setBusyAction(false);
    }
  };

  const startReply = (msg: GmailMessageDetail) => {
    const addrMatch = /<([^>]+)>/.exec(msg.from);
    setDraftTo((addrMatch ? addrMatch[1] : msg.from).trim());
    setDraftSubject(msg.subject.toLowerCase().startsWith('re:') ? msg.subject : `Re: ${msg.subject}`);
    setDraftBody(`\n\n--- On ${msg.date}, ${msg.from} wrote ---\n${msg.bodyText.slice(0, 600)}`);
    setDraftThreadId(msg.threadId);
    setComposing(true);
    setActionMsg(null);
  };

  const startNewCompose = () => {
    setSelected(null);
    setDraftTo('');
    setDraftSubject('');
    setDraftBody('');
    setDraftThreadId(undefined);
    setComposing(true);
    setActionMsg(null);
  };

  const saveDraft = async () => {
    if (!gmailToken || busyAction) return;
    setBusyAction(true);
    setActionMsg(null);
    try {
      await createGmailDraft(gmailToken, {
        to: draftTo.trim(),
        subject: draftSubject.trim(),
        body: draftBody,
        threadId: draftThreadId,
      });
      setActionMsg({ text: 'Saved draft in Gmail.', tone: 'ok' });
      if (folder === 'DRAFT') {
        void fetchList('DRAFT', activeQuery);
      }
    } catch (err) {
      handleApiError(err, 'Failed to save draft.');
    } finally {
      setBusyAction(false);
    }
  };

  const executeConfirmedAction = async () => {
    if (!gmailToken || !confirmState || busyAction) return;
    const action = confirmState;
    setConfirmState(null);
    setBusyAction(true);
    setActionMsg(null);
    try {
      if (action.kind === 'send') {
        await sendGmailMessage(gmailToken, {
          to: action.to,
          subject: action.subject,
          body: action.body,
          threadId: action.threadId,
        });
        setComposing(false);
        setDraftTo('');
        setDraftSubject('');
        setDraftBody('');
        setDraftThreadId(undefined);
        setActionMsg({ text: `Sent email to ${action.to}.`, tone: 'ok' });
        void fetchList(folder, activeQuery);
      } else if (action.kind === 'trash') {
        await trashGmailMessage(gmailToken, action.message.id);
        setMessages((prev) => prev.filter((m) => m.id !== action.message.id));
        if (selected?.id === action.message.id) setSelected(null);
        setActionMsg({ text: 'Moved email to Trash.', tone: 'ok' });
      } else if (action.kind === 'delete') {
        await deleteGmailMessagePermanently(gmailToken, action.message.id);
        setMessages((prev) => prev.filter((m) => m.id !== action.message.id));
        if (selected?.id === action.message.id) setSelected(null);
        setActionMsg({ text: 'Email permanently deleted.', tone: 'ok' });
      }
    } catch (err) {
      handleApiError(err, 'Gmail action failed.');
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <aside
      className="fixed top-12 right-0 bottom-14 z-40 w-full max-w-[490px] bg-[#04070e]/97 border-l border-slate-700/50 flex flex-col shadow-2xl"
      aria-label="Gmail Workspace"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-700/45 shrink-0">
        <div className="min-w-0">
          <h2 className="font-display text-[22px] tracking-wide font-bold text-white uppercase leading-none flex items-center gap-2">
            <Mail className="w-4 h-4 text-[#ff4f7d]" />
            <span>GMAIL</span>
          </h2>
          {gmailUser && gmailToken && (
            <p className="mt-1 font-mono text-[10px] text-slate-400 truncate">
              {gmailUser.email || 'Connected Google account'}
            </p>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {gmailToken && (
            <>
              <button
                type="button"
                onClick={startNewCompose}
                className="hud-btn flex items-center gap-1"
                title="Compose Email"
              >
                <PenSquare className="w-3 h-3" />
                <span>Compose</span>
              </button>
              <button
                type="button"
                onClick={() => void props.onSignOut()}
                className="hud-btn p-1.5"
                title="Disconnect Google Account"
                aria-label="Disconnect Google Account"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </>
          )}
          <button type="button" onClick={props.onClose} className="hud-btn p-1.5" aria-label="Close Gmail">
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Signed-Out Connect Screen (No Fake/Seeded Data) */}
      {!gmailToken ? (
        <div className="flex-1 flex flex-col items-center justify-center px-6 text-center space-y-5">
          <div className="w-12 h-12 border border-slate-700/70 bg-[#080d18] flex items-center justify-center">
            <Mail className="w-6 h-6 text-[#ff4f7d]" />
          </div>
          <div className="space-y-2 max-w-xs">
            <h3 className="font-display text-[22px] tracking-wide uppercase text-white">
              Connect Your Gmail
            </h3>
            <p className="text-[13px] text-slate-300 leading-relaxed">
              Sign in with Google to browse real inbox messages, search threads, manage drafts and stars, and send or delete emails with explicit confirmation.
            </p>
            <p className="font-mono text-[10px] text-slate-500">
              Your Google access token is held strictly in memory and cleared on sign-out. Sending or deleting always asks for confirmation first.
            </p>
          </div>

          {authNotice && (
            <p className="max-w-xs border border-[#ff1f5a]/55 bg-[#ff1f5a]/10 px-3 py-2 font-mono text-[11px] text-[#ff9bb5]">
              {authNotice}
            </p>
          )}

          {/* Official-style Sign in with Google button */}
          <button
            type="button"
            disabled={isSigningIn}
            onClick={() => void props.onSignIn()}
            className="inline-flex items-center justify-center gap-3 h-10 px-4 bg-white hover:bg-slate-100 text-[#1f1f1f] border border-[#747775]/40 text-[14px] font-medium tracking-[0.01em] transition-colors cursor-pointer disabled:opacity-60"
          >
            <svg
              version="1.1"
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 48 48"
              className="w-[18px] h-[18px] block shrink-0"
              aria-hidden="true"
            >
              <path
                fill="#EA4335"
                d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
              />
              <path
                fill="#4285F4"
                d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
              />
              <path
                fill="#FBBC05"
                d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
              />
              <path
                fill="#34A853"
                d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
              />
              <path fill="none" d="M0 0h48v48H0z" />
            </svg>
            <span>{isSigningIn ? 'Connecting...' : 'Sign in with Google'}</span>
          </button>
        </div>
      ) : (
        <>
          {/* Folder Bar & Search */}
          {!composing && !selected && (
            <div className="px-4 py-3 border-b border-slate-800 space-y-2.5 shrink-0">
              <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                {FOLDERS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => {
                      setFolder(f.id);
                      setActionMsg(null);
                    }}
                    className={`hud-btn text-[10px] py-1 px-2 ${folder === f.id ? 'hud-btn-active' : ''}`}
                  >
                    {f.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => void fetchList(folder, activeQuery)}
                  className="hud-btn p-1 ml-auto"
                  title="Refresh"
                  aria-label="Refresh Gmail list"
                >
                  <RefreshCw className={`w-3 h-3 ${loadingList ? 'animate-spin' : ''}`} />
                </button>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setActiveQuery(searchDraft.trim());
                }}
                className="flex gap-2"
              >
                <input
                  type="text"
                  value={searchDraft}
                  onChange={(e) => setSearchDraft(e.target.value)}
                  placeholder="Search Gmail (e.g. from:alex, has:attachment)"
                  className="flex-1 bg-[#080d18] border border-slate-700/60 px-3 py-1.5 text-[12px] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#ff1f5a]"
                />
                <button type="submit" className="hud-btn px-2.5" aria-label="Search Gmail">
                  <Search className="w-3.5 h-3.5" />
                </button>
              </form>
            </div>
          )}

          {/* Action Feedback Banner */}
          {actionMsg && (
            <div
              className={`mx-4 mt-3 px-3 py-2 border font-mono text-[10px] flex items-center justify-between gap-2 shrink-0 ${
                actionMsg.tone === 'err'
                  ? 'border-[#ff1f5a]/60 bg-[#ff1f5a]/10 text-[#ff9bb5]'
                  : 'border-emerald-500/50 bg-emerald-950/20 text-emerald-200'
              }`}
            >
              <span className="truncate">{actionMsg.text}</span>
              <button
                type="button"
                onClick={() => setActionMsg(null)}
                className="text-slate-300 hover:text-white shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Main Body */}
          <div className="flex-1 overflow-y-auto monday-scroll px-4 py-3">
            {/* Compose / Reply View */}
            {composing && (
              <div className="space-y-3">
                <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                  <button
                    type="button"
                    onClick={() => setComposing(false)}
                    className="inline-flex items-center gap-1 font-mono text-[10px] uppercase text-slate-300 hover:text-white"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Back</span>
                  </button>
                  <span className="font-mono text-[10px] uppercase text-[#ff6b93]">
                    {draftThreadId ? 'Reply · Confirm Before Send' : 'New Message · Confirm Before Send'}
                  </span>
                </div>

                <input
                  type="email"
                  value={draftTo}
                  onChange={(e) => setDraftTo(e.target.value)}
                  placeholder="Recipient email (To)"
                  className="w-full bg-[#080d18] border border-slate-700/60 px-3 py-2 text-[12px] text-white placeholder:text-slate-500 focus:outline-none focus:border-[#ff1f5a]"
                />
                <input
                  type="text"
                  value={draftSubject}
                  onChange={(e) => setDraftSubject(e.target.value)}
                  placeholder="Subject"
                  className="w-full bg-[#080d18] border border-slate-700/60 px-3 py-2 text-[12px] text-white placeholder:text-slate-500 focus:outline-none focus:border-[#ff1f5a]"
                />
                <textarea
                  value={draftBody}
                  onChange={(e) => setDraftBody(e.target.value)}
                  rows={10}
                  placeholder="Write your email..."
                  className="w-full bg-[#080d18] border border-slate-700/60 px-3 py-2 text-[13px] leading-relaxed text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#ff1f5a] resize-y"
                />

                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busyAction || !draftBody.trim()}
                    onClick={() => void saveDraft()}
                    className="hud-btn flex-1 py-2 disabled:opacity-40"
                  >
                    Save Draft
                  </button>
                  <button
                    type="button"
                    disabled={busyAction || !draftTo.trim() || !draftBody.trim()}
                    onClick={() =>
                      setConfirmState({
                        kind: 'send',
                        to: draftTo.trim(),
                        subject: draftSubject.trim() || '(no subject)',
                        body: draftBody,
                        threadId: draftThreadId,
                      })
                    }
                    className="hud-btn hud-btn-active flex-1 py-2 flex items-center justify-center gap-1.5 disabled:opacity-40"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>Review &amp; Send</span>
                  </button>
                </div>
              </div>
            )}

            {/* Selected Message Reader */}
            {!composing && (loadingDetail || selected) && (
              <div className="space-y-3">
                <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                  <button
                    type="button"
                    onClick={() => setSelected(null)}
                    className="inline-flex items-center gap-1 font-mono text-[10px] uppercase text-slate-300 hover:text-white"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Back to {folder}</span>
                  </button>
                  {selected && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void toggleStar(selected)}
                        className="hud-btn p-1.5"
                        title={selected.starred ? 'Remove star' : 'Star message'}
                      >
                        <Star
                          className={`w-3.5 h-3.5 ${
                            selected.starred ? 'fill-amber-300 text-amber-300' : 'text-slate-400'
                          }`}
                        />
                      </button>
                      <button
                        type="button"
                        onClick={() => void toggleUnread(selected)}
                        className="hud-btn p-1.5"
                        title={selected.unread ? 'Mark read' : 'Mark unread'}
                      >
                        {selected.unread ? <MailOpen className="w-3.5 h-3.5" /> : <Mail className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  )}
                </div>

                {loadingDetail && (
                  <div className="space-y-3 py-2 animate-pulse">
                    <div className="h-5 bg-slate-800/80 w-3/4" />
                    <div className="h-3 bg-slate-800/60 w-1/2" />
                    <div className="h-32 bg-slate-900/80 w-full" />
                  </div>
                )}

                {!loadingDetail && selected && (
                  <>
                    <div className="space-y-1.5 border-b border-slate-800 pb-3">
                      <h3 className="text-[16px] font-semibold text-white leading-snug">
                        {selected.subject}
                      </h3>
                      <p className="font-mono text-[10px] text-slate-300 break-all">
                        From: {selected.from}
                      </p>
                      {selected.to && (
                        <p className="font-mono text-[10px] text-slate-400 break-all">
                          To: {selected.to}
                        </p>
                      )}
                      <p className="font-mono text-[10px] text-slate-500">{selected.date}</p>
                    </div>

                    <div className="text-[13px] text-slate-200 leading-relaxed whitespace-pre-wrap break-words bg-[#070b14] border border-slate-800/80 p-3.5 max-h-[46vh] overflow-y-auto monday-scroll">
                      {selected.bodyText || '(Empty message body)'}
                    </div>

                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => startReply(selected)}
                        className="hud-btn flex items-center gap-1"
                      >
                        <Reply className="w-3 h-3" />
                        <span>Reply</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          props.onAskMonday(
                            `Summarize this email and suggest a brief reply (do not send without my approval).\nFrom: ${selected.from}\nSubject: ${selected.subject}\n\n${selected.bodyText.slice(0, 1400)}`
                          );
                          props.onClose();
                        }}
                        className="hud-btn flex items-center gap-1"
                      >
                        <Sparkles className="w-3 h-3 text-[#ff6b93]" />
                        <span>Ask MONDAY</span>
                      </button>
                      {folder !== 'TRASH' && (
                        <button
                          type="button"
                          onClick={() => setConfirmState({ kind: 'trash', message: selected })}
                          className="hud-btn hud-btn-danger flex items-center gap-1"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Trash</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setConfirmState({ kind: 'delete', message: selected })}
                        className="hud-btn hud-btn-danger flex items-center gap-1"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>Delete</span>
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Message List */}
            {!composing && !selected && !loadingDetail && (
              <>
                {listError && (
                  <div className="border border-[#ff1f5a]/55 bg-[#ff1f5a]/10 p-3 space-y-2 mb-3">
                    <p className="font-mono text-[11px] text-[#ff9bb5]">{listError}</p>
                    <button
                      type="button"
                      onClick={() => void fetchList(folder, activeQuery)}
                      className="hud-btn"
                    >
                      Retry
                    </button>
                  </div>
                )}

                {loadingList ? (
                  <div className="space-y-2.5">
                    {[1, 2, 3, 4, 5].map((i) => (
                      <div key={i} className="border border-slate-800/70 p-3 space-y-2 animate-pulse">
                        <div className="h-3 bg-slate-800/80 w-1/3" />
                        <div className="h-3.5 bg-slate-800/60 w-3/4" />
                        <div className="h-2.5 bg-slate-900 w-full" />
                      </div>
                    ))}
                  </div>
                ) : messages.length === 0 && !listError ? (
                  <div className="py-16 text-center space-y-2">
                    <Mail className="w-6 h-6 text-slate-600 mx-auto" />
                    <p className="text-[13px] text-slate-400">
                      {activeQuery
                        ? `No messages match "${activeQuery}" in ${folder}.`
                        : `No messages in ${folder}.`}
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-slate-800/70">
                    {messages.map((msg) => (
                      <div
                        key={msg.id}
                        className="py-3 flex items-start gap-2.5 hover:bg-white/[0.03] px-1.5 transition-colors"
                      >
                        <button
                          type="button"
                          onClick={() => void toggleStar(msg)}
                          className="mt-0.5 text-slate-500 hover:text-amber-300 shrink-0"
                          aria-label={msg.starred ? 'Unstar' : 'Star'}
                        >
                          <Star
                            className={`w-3.5 h-3.5 ${
                              msg.starred ? 'fill-amber-300 text-amber-300' : ''
                            }`}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => void openMessage(msg)}
                          className="flex-1 min-w-0 text-left space-y-0.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`text-[12px] truncate ${
                                msg.unread ? 'font-semibold text-white' : 'text-slate-300'
                              }`}
                            >
                              {extractSenderLabel(msg.from)}
                            </span>
                            <span className="font-mono text-[10px] text-slate-500 tabular-nums shrink-0">
                              {formatDateShort(msg.date, msg.internalDate)}
                            </span>
                          </div>
                          <p
                            className={`text-[12px] truncate ${
                              msg.unread ? 'font-medium text-white' : 'text-slate-300'
                            }`}
                          >
                            {msg.subject}
                          </p>
                          <p className="text-[11px] text-slate-500 truncate">{msg.snippet}</p>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </>
      )}

      {/* Explicit Confirmation Modal for Mutating / Destructive Gmail Actions */}
      {confirmState && (
        <div
          className="absolute inset-0 z-50 bg-[#030306]/90 flex items-center justify-center p-5"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm Gmail action"
        >
          <div className="w-full max-w-sm border border-[#ff1f5a]/65 bg-[#060912] p-5 space-y-4 shadow-2xl">
            <h3 className="font-display text-[20px] uppercase tracking-wide text-white">
              {confirmState.kind === 'send'
                ? 'Confirm Email Send'
                : confirmState.kind === 'trash'
                ? 'Move Email to Trash?'
                : 'Delete Email Permanently?'}
            </h3>

            {confirmState.kind === 'send' && (
              <div className="space-y-2 text-[12px] text-slate-200">
                <p className="font-mono text-[10px] text-slate-400 break-all">
                  To: <span className="text-white">{confirmState.to}</span>
                </p>
                <p className="font-mono text-[10px] text-slate-400 break-all">
                  Subject: <span className="text-white">{confirmState.subject}</span>
                </p>
                <pre className="max-h-32 overflow-y-auto monday-scroll border border-slate-800 bg-[#04060c] p-2.5 text-[11px] whitespace-pre-wrap font-sans text-slate-300">
                  {confirmState.body}
                </pre>
                <p className="font-mono text-[10px] text-amber-200">
                  Sending an external email cannot be undone.
                </p>
              </div>
            )}

            {confirmState.kind === 'trash' && (
              <p className="text-[12px] text-slate-300 leading-relaxed">
                Move <span className="text-white font-medium">"{confirmState.message.subject}"</span> from{' '}
                {extractSenderLabel(confirmState.message.from)} to Trash?
              </p>
            )}

            {confirmState.kind === 'delete' && (
              <p className="text-[12px] text-[#ff9bb5] leading-relaxed">
                Permanently delete <span className="text-white font-medium">"{confirmState.message.subject}"</span>? This bypasses Trash and cannot be undone.
              </p>
            )}

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setConfirmState(null)}
                className="hud-btn flex-1 py-2"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void executeConfirmedAction()}
                className={`hud-btn flex-1 py-2 ${
                  confirmState.kind === 'send' ? 'hud-btn-active' : 'hud-btn-danger'
                }`}
              >
                {confirmState.kind === 'send'
                  ? 'Confirm Send'
                  : confirmState.kind === 'trash'
                  ? 'Move to Trash'
                  : 'Delete Forever'}
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
