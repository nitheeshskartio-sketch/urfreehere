/**
 * "What's new": shown once after updating to a version listed here.
 * Add an entry only for releases with new features (newest first); bug-fix
 * releases get none, so no card shows. Keep it short and friendly.
 */
export const WHATS_NEW: Record<string, string[]> = {
  '2.3': [
    '📰 The official Humble chat: news from us, react to let us know what you think',
    '✍️ Formatting: *bold*, _italic_, ~strike~, `code`, "- " lists and ||spoilers||',
    '👍 Double-tap a message to like it',
    '😀 Pick your own 5 quick reactions (Settings → Appearance)',
    '⌨️ Type / for commands and :fire for emoji',
    '↪️ "Forwarded" labels, forward with a comment, and reply counts',
    '✏️ Tap "edited" to see what a message said before',
    '📌 Mark as unread, @ Mentions filter, and select several chats',
    '🔕 Mute one person in a group',
    '🛡️ Verify a contact with a safety code',
    '🙈 Panic hide: Ctrl+Shift+L or triple-tap the logo',
    '🩺 Settings → Connection checks what\'s wrong when things don\'t connect',
  ],
};
