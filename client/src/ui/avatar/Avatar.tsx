import { Users } from 'lucide-react';
import { AvatarArt, initials, initialsColor } from './avatars';
import type { AvatarRef } from './avatars';

/** ☕ supporters (user IDs): their pictures get a soft gold ring. Kept up to date by the chat engine. */
export const goldSeeds = new Set<string>();

/** Profile or group picture: uploaded image, illustration, generated pattern, or initials. */
export function Avatar({
  avatar,
  name,
  seed,
  size = 40,
  group = false,
  online,
  className = '',
}: {
  avatar: AvatarRef | undefined;
  name: string;
  seed?: string;
  size?: number;
  group?: boolean;
  online?: boolean;
  className?: string;
}) {
  const style = { width: size, height: size };
  let inner;
  if (avatar && avatar.startsWith('data:image/')) {
    // Painted as a background, not an <img>: no "Save image", "Open image in new
    // tab", drag-out or long-press save. (A screenshot can't be prevented.)
    inner = (
      <span
        className="block size-full select-none bg-cover bg-center [-webkit-touch-callout:none]"
        style={{ backgroundImage: `url("${avatar.replace(/["\\\n]/g, '')}")` }}
        onContextMenu={(ev) => ev.preventDefault()}
        onDragStart={(ev) => ev.preventDefault()}
        role="img"
        aria-label={name}
      />
    );
  } else if (avatar && (avatar.startsWith('ill:') || avatar.startsWith('gen:'))) {
    inner = <AvatarArt refId={avatar} />;
  } else if (group && !name) {
    inner = (
      <span className="flex size-full items-center justify-center bg-subtle text-muted">
        <Users style={{ width: size * 0.45, height: size * 0.45 }} />
      </span>
    );
  } else {
    inner = (
      <span
        className="flex size-full select-none items-center justify-center font-semibold text-white"
        style={{ background: initialsColor(seed ?? name), fontSize: Math.max(11, size * 0.38) }}
      >
        {initials(name)}
      </span>
    );
  }
  return (
    <span
      className={`relative inline-block shrink-0 ${className}`}
      style={style}
    >
      {!group && seed && size >= 18 && goldSeeds.has(seed) && <span className="supporter-ring" aria-hidden />}
      <span className="block size-full overflow-hidden rounded-full bg-surface">{inner}</span>
      {online !== undefined && (
        <span
          className={`absolute bottom-0 right-0 rounded-full border-2 border-panel ${online ? 'bg-success' : 'bg-line-strong'}`}
          style={{ width: Math.max(10, size * 0.28), height: Math.max(10, size * 0.28) }}
          aria-label={online ? 'Online' : 'Offline'}
        />
      )}
    </span>
  );
}
