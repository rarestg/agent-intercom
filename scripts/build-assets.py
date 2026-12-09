#!/usr/bin/env python3
"""Builds the README artwork in docs/assets/ (hand-written SVG, no dependencies).

Run: python3 scripts/build-assets.py
SVGs animate with SMIL and CSS, which GitHub and npm render inside <img> tags.
Fonts are system stacks because an <img> SVG cannot load web fonts.
"""
import os
from html import escape

OUT = os.path.join(os.path.dirname(__file__), '..', 'docs', 'assets')
SANS = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif"
MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace"

# Agent colors: Claude warm orange, Codex green, Antigravity blue-violet.
CLAUDE, CODEX, GEMINI = '#E07A55', '#19C37D', '#7B8CFF'
HUB = '#F5C451'
BG0, BG1 = '#0B1020', '#161D38'
INK, MUTED = '#E8ECF8', '#9AA4C7'


def write(name, svg):
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, name), 'w') as f:
        f.write(svg.strip() + '\n')
    print('wrote', name)


def frame(w, h, body, defs='', radius=24):
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}" role="img">
<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="{BG0}"/><stop offset="1" stop-color="{BG1}"/></linearGradient>
  <pattern id="dots" width="24" height="24" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.2" fill="#ffffff" opacity="0.06"/></pattern>
  {defs}
</defs>
<rect width="{w}" height="{h}" rx="{radius}" fill="url(#bg)"/>
<rect width="{w}" height="{h}" rx="{radius}" fill="url(#dots)"/>
{body}
</svg>'''


# ---- animation helper
def packet(path_id, color, dur, begin, reverse=False):
    kp = '1;0' if reverse else '0;1'
    # Starts invisible: before `begin` a moving dot would otherwise sit at (0,0).
    return f'''<circle r="6" fill="{color}" opacity="0">
  <animateMotion dur="{dur}s" begin="{begin}s" repeatCount="indefinite" keyPoints="{kp}" keyTimes="0;1" calcMode="linear"><mpath href="#{path_id}"/></animateMotion>
  <animate attributeName="opacity" values="0;1;1;0" keyTimes="0;0.1;0.85;1" dur="{dur}s" begin="{begin}s" repeatCount="indefinite"/>
</circle>'''


# ---------------------------------------------------------------- terminal demo
def demo():
    W, H, T = 1280, 600, 15.0  # T = loop length in seconds

    def term(x, title, color):
        return f'''
<g transform="translate({x},90)">
  <rect width="560" height="470" rx="14" fill="#0A0E1C" stroke="#262F57"/>
  <rect width="560" height="40" rx="14" fill="#141A33"/><rect y="26" width="560" height="14" fill="#141A33"/>
  <circle cx="22" cy="20" r="6" fill="#FF5F57"/><circle cx="42" cy="20" r="6" fill="#FEBC2E"/><circle cx="62" cy="20" r="6" fill="#28C840"/>
  <text x="280" y="25" text-anchor="middle" font-family="{MONO}" font-size="13" fill="{MUTED}">{title}</text>
  <circle cx="530" cy="20" r="5" fill="{color}"/>
</g>'''

    # (pane x, line index, show-at seconds, color, text)
    L, R = 60, 660
    C = '#C9D1F0'
    script = [
        (L, 0, 0.4, INK, '> ask codex to review src/parser.ts'),
        (L, 1, 1.4, CLAUDE, '● mail_send(to: "codex.4f2a",'),
        (L, 2, 1.5, C, '    body: "Review src/parser.ts for edge cases")'),
        (L, 3, 2.1, MUTED, '  ⎿ sent 1792…a1b2 to codex.4f2a'),
        (L, 4, 2.4, MUTED, '  waiting for the reply… (no polling)'),
        (R, 0, 3.4, HUB, '[agent-intercom] message a1b2 from claude.advisor:'),
        (R, 1, 3.5, C, 'Review src/parser.ts for edge cases'),
        (R, 3, 4.4, CODEX, '• Reading src/parser.ts (212 lines)'),
        (R, 4, 5.3, CODEX, '• Running the parser on odd inputs'),
        (R, 5, 6.3, C, '  2 issues: empty input throws,'),
        (R, 6, 6.4, C, '  CRLF line endings split tokens'),
        (R, 8, 7.3, CODEX, '● mail_send(to: "claude.advisor",'),
        (R, 9, 7.4, C, '    reply_to: "a1b2", body: "2 issues…")'),
        (L, 6, 8.6, HUB, '[agent-intercom] message c3d4 from codex.4f2a'),
        (L, 7, 8.7, HUB, '(re a1b2):'),
        (L, 8, 8.8, C, '2 issues: empty input throws; CRLF'),
        (L, 9, 8.9, C, 'line endings split tokens.'),
        (L, 11, 9.9, CLAUDE, '● Fixing both and adding tests…'),
        (L, 12, 10.9, CODEX, '  ✓ 14 passed'),
    ]
    lines = []
    for x, row, t, color, text in script:
        a = t / T
        lines.append(f'<text x="{x + 22}" y="{168 + row * 30}" font-family="{MONO}" font-size="15.5" fill="{color}" opacity="0" xml:space="preserve">{escape(text)}'
                     f'<animate attributeName="opacity" values="0;0;1;1;0" keyTimes="0;{a:.4f};{a + 0.012:.4f};0.95;1" dur="{T}s" repeatCount="indefinite"/></text>')

    def flight(t0, t1, left_to_right, color):
        a, b = t0 / T, t1 / T
        x0, x1 = (626, 654) if left_to_right else (654, 626)
        return f'''<g opacity="0">
  <animate attributeName="opacity" values="0;0;1;1;0;0" keyTimes="0;{a:.3f};{a + .005:.3f};{b:.3f};{b + .005:.3f};1" dur="{T}s" repeatCount="indefinite"/>
  <circle cy="325" r="9" fill="{color}"><animate attributeName="cx" values="{x0};{x0};{x1};{x1}" keyTimes="0;{a:.3f};{b:.3f};1" dur="{T}s" repeatCount="indefinite"/></circle>
</g>'''

    body = f'''
<text x="640" y="54" text-anchor="middle" font-family="{SANS}" font-size="24" font-weight="700" fill="{INK}">Claude asks Codex for a review. The answer arrives as a new turn.</text>
{term(L, 'claude — my-api', CLAUDE)}
{term(R, 'codex — reviewer', CODEX)}
<line x1="626" y1="325" x2="654" y2="325" stroke="#2A3366" stroke-width="3" stroke-dasharray="4 5"/>
{flight(2.2, 3.3, True, CLAUDE)}
{flight(7.5, 8.5, False, CODEX)}
{''.join(lines)}
'''
    write('demo.svg', frame(W, H, body, radius=24))


# ---------------------------------------------------------------- how push works
def flow():
    W, H = 1280, 520

    def box(x, y, w, h, title, sub, color, mono_sub=True):
        return f'''<g transform="translate({x},{y})">
  <rect width="{w}" height="{h}" rx="14" fill="#10162E" stroke="{color}" stroke-width="2"/>
  <text x="{w / 2}" y="{h / 2 - 4}" text-anchor="middle" font-family="{SANS}" font-size="18" font-weight="700" fill="{INK}">{title}</text>
  <text x="{w / 2}" y="{h / 2 + 20}" text-anchor="middle" font-family="{MONO if mono_sub else SANS}" font-size="13" fill="{MUTED}">{sub}</text>
</g>'''

    def arrow(pid, d, color, dashed=False, dots=True, begin=0.0):
        dash = ' stroke-dasharray="7 7"' if dashed else ''
        dot = packet(pid, color, 2.2, begin) if dots else ''
        return (f'<path id="{pid}" d="{d}" fill="none" stroke="{color}" stroke-opacity="0.55" stroke-width="2.5"{dash} marker-end="url(#ah)"/>' + dot)

    defs = f'<marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10z" fill="{MUTED}"/></marker>'
    body = f'''
<text x="640" y="56" text-anchor="middle" font-family="{SANS}" font-size="26" font-weight="800" fill="{INK}">How live push works</text>
<text x="640" y="86" text-anchor="middle" font-family="{SANS}" font-size="16" fill="{MUTED}">Event-driven: one file-system watcher, no polling, each message delivered exactly once</text>
{box(40, 200, 200, 100, 'mail_send', 'from any agent', HUB)}
{box(300, 200, 230, 100, 'inbox', '~/.agent-mail/&lt;name&gt;/', HUB)}
<g transform="translate(590,150)">
  <rect width="250" height="200" rx="16" fill="#151B3A" stroke="{HUB}" stroke-width="2.5"/>
  <text x="125" y="40" text-anchor="middle" font-family="{SANS}" font-size="20" font-weight="800" fill="{HUB}">pushd</text>
  <text x="125" y="78" text-anchor="middle" font-family="{SANS}" font-size="15" fill="{INK}">① claim  →  .pushing</text>
  <text x="125" y="108" text-anchor="middle" font-family="{SANS}" font-size="15" fill="{INK}">② inject into session</text>
  <text x="125" y="138" text-anchor="middle" font-family="{SANS}" font-size="15" fill="{INK}">③ move to read/</text>
  <text x="125" y="176" text-anchor="middle" font-family="{SANS}" font-size="13" fill="{MUTED}">failed? back to inbox, retry</text>
</g>
{box(960, 120, 280, 84, 'Claude Code', '/tmp/cc-socks/&lt;pid&gt;.sock', CLAUDE)}
{box(960, 214, 280, 84, 'Codex CLI', 'app-server · turn/start', CODEX)}
{box(960, 308, 280, 84, 'Antigravity (agy)', 'agentapi send-message', GEMINI)}
{arrow('f1', 'M240,250 L294,250', HUB, begin=0)}
{arrow('f2', 'M530,250 L584,250', HUB, begin=0.4)}
{arrow('f3', 'M840,220 C900,220 900,162 954,162', CLAUDE, begin=0.8)}
{arrow('f4', 'M840,250 L954,256', CODEX, begin=1.0)}
{arrow('f5', 'M840,280 C900,280 900,350 954,350', GEMINI, begin=1.2)}
<path d="M415,300 L415,440 L640,440" fill="none" stroke="{MUTED}" stroke-opacity="0.5" stroke-width="2" stroke-dasharray="6 7" marker-end="url(#ah)"/>
{box(650, 405, 330, 70, 'no open session?', 'stays in the inbox for mail_check', '#3A4475', mono_sub=False)}
'''
    write('how-push-works.svg', frame(W, H, body, defs, radius=24))


if __name__ == '__main__':
    demo(); flow()
