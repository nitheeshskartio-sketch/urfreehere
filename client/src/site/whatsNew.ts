/**
 * "What's new": shown once after updating to a version listed here.
 * Add an entry only for releases with new features (newest first); bug-fix
 * releases get none, so no card shows. Keep it short and friendly.
 */
export const WHATS_NEW: Record<string, string[]> = {
  '3.4': [
    '🎬 Videos: send them with your photos (📎 → Photos & videos) and watch them right in Humble',
  ],
  '3.3': [
    '🔗 Links: every link shared in a chat, next to Photos and Documents in the info panel',
    '🖼️ Link previews for every link in your chats (Settings → Privacy to turn off)',
  ],
  '3.1': [
    '🖼️ Stickers: add many photos at once with "Add many"',
    '⭐ Favourite stickers and a Recent shelf at the top of the Stickers tab',
  ],
  '3.0': [
    '☕ Supporters now shine: ☕ next to their name everywhere and a soft gold ring around their picture',
  ],
  '2.9': [
    '🔒 Lock button at the top: lock Humble behind your PIN in one click (or Ctrl+Shift+L)',
  ],
  '2.8': [
    '🔐 App PIN: Humble can ask for your PIN every time it opens (Settings → Privacy)',
    '🔠 Two smaller text sizes: Tiny and Smallest',
    '⫷ Hide the chat list for more room (button at the left of the chat header)',
  ],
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
