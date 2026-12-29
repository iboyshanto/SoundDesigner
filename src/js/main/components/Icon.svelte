<script lang="ts">
  export type IconName =
    | "activity" | "add" | "back" | "check" | "chevron" | "close" | "collapse" | "download"
    | "cloud" | "cloudCheck" | "drive" | "drag" | "folder" | "folderStack" | "forward" | "grid" | "heart" | "library" | "list" | "loop"
    | "lock" | "unlock" | "minus" | "more" | "next" | "pause" | "pin" | "play" | "previous" | "refresh"
    | "attach" | "chat" | "copy" | "expand" | "send" | "reverse" | "search" | "settings" | "sliders" | "sparkles" | "stop"
    | "trash" | "volume" | "waveform" | "zoomIn" | "zoomOut";

  let { name, size = 16 }: { name: IconName; size?: number } = $props();

  const paths: Record<IconName, string> = {
    activity: '<path d="M3 12h3l2.2-6 3.2 12L14 9l2 3h5" />',
    add: '<path d="M12 5v14M5 12h14" />',
    back: '<path d="m15 18-6-6 6-6" />',
    check: '<path d="m5 12 4 4L19 6" />',
    chevron: '<path d="m8 10 4 4 4-4" />',
    close: '<path d="m7 7 10 10M17 7 7 17" />',
    cloud: '<path d="M7 18h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 8.5 4.8 4.8 0 0 0 7 18Z" />',
    cloudCheck: '<path d="M7 18h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 8.5 4.8 4.8 0 0 0 7 18Z" /><path d="m9.5 13 1.8 1.8 3.5-4" />',
    collapse: '<path d="m9 18-6-6 6-6M15 6l6 6-6 6" />',
    download: '<path d="M12 3v12m0 0 4-4m-4 4-4-4M5 20h14" />',
    drive: '<path d="M5 6h14l2 9H3l2-9Z" /><path d="M3 15v3h18v-3M16.5 16.5h.01M13.5 16.5h.01" />',
    drag: '<path d="M8 6h.01M8 12h.01M8 18h.01M16 6h.01M16 12h.01M16 18h.01" />',
    folder: '<path d="M3 7.5h7l2-2h9v13H3z" />',
    folderStack: '<path d="M3 6h6l2-2h8v3M3 6v10" /><path d="M6 10h6l2-2h7v12H6z" />',
    forward: '<path d="m9 18 6-6-6-6" />',
    heart: '<path d="M20.2 5.8a5.5 5.5 0 0 0-7.8 0L12 6.2l-.4-.4a5.5 5.5 0 0 0-7.8 7.8L12 21l8.2-7.4a5.5 5.5 0 0 0 0-7.8Z" />',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    library: '<path d="M4 4h4v16H4zM10 4h4v16h-4zM16 6l4-1 2 14-4 1z" />',
    list: '<path d="M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01" />',
    loop: '<path d="M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-1v2a3 3 0 0 1-3 3H3" />',
    lock: '<rect x="5" y="10" width="14" height="10" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" />',
    unlock: '<rect x="5" y="10" width="14" height="10" rx="2" /><path d="M8 10V7a4 4 0 0 1 7.5-2" />',
    minus: '<path d="M5 12h14" />',
    more: '<path d="M5 12h.01M12 12h.01M19 12h.01" />',
    next: '<path d="m6 5 10 7L6 19zM18 5v14" />',
    pause: '<path d="M8 5v14M16 5v14" />',
    pin: '<path d="M7 4h10l-1 7 2 2v2H6v-2l2-2-1-7Z" /><path d="M12 15v6" />',
    play: '<path d="m8 5 11 7-11 7z" />',
    previous: '<path d="m18 5-10 7 10 7zM6 5v14" />',
    refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" /><path d="M21 3v5h-5" />',
    reverse: '<path d="m11 6-8 6 8 6V6Zm10 0-8 6 8 6V6Z" />',
    search: '<circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" />',
    settings: '<circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-4V21a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14H2.8v-4H3a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1a1.7 1.7 0 0 0 1.9.3A1.7 1.7 0 0 0 10 3V2.8h4V3a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1Z" />',
    sliders: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10M14 5v4M6 15v4" />',
    send: '<path d="M12 19V5M6 11l6-6 6 6" />',
    attach: '<path d="M9 18V6l11-2v11" /><circle cx="6.5" cy="18" r="2.5" /><circle cx="17.5" cy="15" r="2.5" />',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4V5a1 1 0 0 1 1-1h10v1" />',
    expand: '<path d="M8 7 3 12l5 5M16 7l5 5-5 5M3 12h18" />',
    chat: '<path d="M20 4H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h3v4l5-4h8a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1z" />',
    sparkles: '<path d="m12 3 1.2 3.8L17 8l-3.8 1.2L12 13l-1.2-3.8L7 8l3.8-1.2zM19 14l.7 2.3L22 17l-2.3.7L19 20l-.7-2.3L16 17l2.3-.7zM5 14l.7 2.3L8 17l-2.3.7L5 20l-.7-2.3L2 17l2.3-.7z" />',
    stop: '<rect x="6" y="6" width="12" height="12" rx="1" />',
    trash: '<path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5" />',
    volume: '<path d="M5 10v4h4l5 4V6L9 10zM17 9a4 4 0 0 1 0 6M19.5 6.5a8 8 0 0 1 0 11" />',
    waveform: '<path d="M3 12h2l1.5-5L9 17l2-12 2.5 14L16 8l2 4h3" />',
    zoomIn: '<circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 5 5M10.5 7.5v6M7.5 10.5h6" />',
    zoomOut: '<circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 5 5M7.5 10.5h6" />',
  };
</script>

<svg aria-hidden="true" class="icon-svg" fill="none" height={size} viewBox="0 0 24 24" width={size}>
  <g stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7">
    {@html paths[name]}
  </g>
</svg>
