import { ArrowLeft } from 'lucide-react';
import { useEffect } from 'react';
import { SiteMark } from '../../../site/Logo';
import { useEngine } from '../hooks';
import { linkify } from '../lib/linkify';
import { clockTime, dayLabel } from '../lib/time';

/** The official "Humble" chat: posts from the site admin, with reactions. Read-only. */
export function NewsView({ showBack, onBack }: { showBack: boolean; onBack: () => void }) {
  const e = useEngine();
  const posts = e.news;
  useEffect(() => {
    void e.fetchNews();
  }, [e]);
  // Seen while it's open.
  useEffect(() => e.markNewsSeen(), [posts.length, e]);
  return (
    <div className="flex h-full min-w-0 flex-col bg-canvas">
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-canvas px-2 sm:px-4">
        {showBack && (
          <button type="button" onClick={onBack} className="rounded-md p-2 text-muted hover:bg-surface hover:text-ink" aria-label="Back to chats">
            <ArrowLeft className="size-5" />
          </button>
        )}
        <span className="grid size-9 place-items-center rounded-full bg-accent-soft">
          <SiteMark className="size-5" />
        </span>
        <span className="min-w-0">
          <span className="block text-[15px] font-semibold">
            Humble <span className="text-[12px] font-medium text-accent">· official</span>
          </span>
          <span className="block text-[12.5px] text-muted">News and updates from the Humble team</span>
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-6">
        {!posts.length && <p className="mt-10 text-center text-sm text-muted">No posts yet.</p>}
        {posts.map((p, i) => {
          const day = new Date(p.at).toDateString();
          const newDay = i === 0 || new Date(posts[i - 1].at).toDateString() !== day;
          const mine = Object.entries(p.reactions).find(([, who]) => who.includes(e.me))?.[0];
          const kinds = Object.entries(p.reactions).filter(([, who]) => who.length);
          return (
            <div key={p.id}>
              {newDay && (
                <div className="my-4 flex items-center gap-3 text-[12px] text-muted">
                  <span className="h-px flex-1 bg-line" />
                  {dayLabel(p.at)}
                  <span className="h-px flex-1 bg-line" />
                </div>
              )}
              <div className="mb-3 flex gap-3">
                <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-full bg-accent-soft">
                  <SiteMark className="size-4" />
                </span>
                <div className="min-w-0 max-w-[min(82%,640px)]">
                  <p className="chat-meta mb-1 text-muted">
                    <span className="font-semibold text-ink-soft">Humble</span> {clockTime(p.at)}
                  </p>
                  <div className="chat-bubble chat-text whitespace-pre-wrap rounded-md bg-panel px-3 py-2 shadow-card [overflow-wrap:anywhere]">{linkify(p.text)}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-1">
                    {kinds.length > 0 && (
                      <span className="inline-flex h-7 items-center rounded-full border border-line bg-panel px-1 shadow-sm">
                        {kinds.map(([em, who]) => (
                          <span key={em} className={`inline-flex h-6 items-center gap-0.5 rounded-full px-1.5 text-[12px] font-semibold ${mine === em ? 'bg-accent-soft text-accent' : 'text-ink-soft'}`}>
                            <span className="text-[14px] leading-none">{em}</span>
                            {who.length > 1 && who.length}
                          </span>
                        ))}
                      </span>
                    )}
                    {e.quickReactions().map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => void e.reactNews(p.id, r.emoji)}
                        className={`grid size-7 place-items-center rounded-full text-[15px] transition-transform hover:scale-110 hover:bg-surface ${mine === r.emoji ? 'bg-accent-soft' : ''}`}
                        aria-label={mine === r.emoji ? `Remove ${r.label} reaction` : `React with ${r.label}`}
                        aria-pressed={mine === r.emoji}
                      >
                        {r.emoji}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <p className="shrink-0 border-t border-line bg-panel px-4 py-3 text-center text-[12.5px] text-muted">Only the Humble team posts here. React to let us know what you think.</p>
    </div>
  );
}
