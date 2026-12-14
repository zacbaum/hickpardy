# Buzzer Board

A family quiz-board game: the laptop (on the TV) is the board, phones are buzzers.
Static site on GitHub Pages; devices talk peer-to-peer via PeerJS (free public
broker), so every device needs internet.

Live: https://zacbaum.github.io/buzzer-board/

## Playing

1. **Laptop → TV:** open `/host.html`, pick a game (or load a JSON file from the laptop), **Create room**.
2. **Players:** open the site on a phone, enter the 4-letter room code and a name (a team can share one phone under a team name).
3. **Quizmaster:** joins the same way with **I'm the quizmaster** ticked. Their phone shows the answer, the board (★ = Daily Double), ✓/✗ buttons and score adjustments. The TV never shows answers until they're revealed.
4. Laptop fallback: click tiles, use the small control bar, or keys **C** correct · **X** wrong · **R** reveal · **Space** continue. Click a score to edit it.

Rules as implemented:
- Buzzers are live as soon as a clue shows; first buzz to reach the laptop wins.
- Wrong answer: lose the value, locked out, buzzers reopen for everyone else.
- Correct answer: gain the value and pick next. Next round starts with the lowest score picking.
- Daily Double: only the picker answers; wager up to their score or the round's top value, whichever is more.
- Final Round: players above zero wager secretly on their phones, type answers, revealed lowest score first.

Timers (on by default, set on the setup screen):
- **Buzz window:** starts when the clue appears: estimated read-aloud time + N seconds (default 5). Nobody buzzes → "Time's up", answer shown, no score change. After a wrong answer the others get a fresh N seconds.
- **Answer clock:** N seconds after a buzz (default 7). When it runs out the quizmaster's phone flashes "rule right or wrong".
- **Final:** read time + 30s with a countdown tune; answers save as players type and lock automatically.

Also: synthesised sound effects (all original tones), board-fill and clue-zoom animations, a lit podium for whoever's answering, "true Daily Double" / all-in buttons, confetti for the winner, and an optional 🎄 Christmas theme (snow, Santa hats, twinkling lights on the TV and phones). Sound, timers and Christmas can be toggled mid-game from the laptop's control bar or the quizmaster's "Scores & settings".

If the laptop refreshes, choose **Resume game** — same room code; phones reconnect by themselves within ~20s.
A phone that lost its tab can rejoin with the **same name** to get its seat and score back.

## Game files

Put games in `games/` and list them in `games/index.json`, or keep them on the laptop
and use the file picker (keeps the answers off the public repo).

```json
{
  "title": "Christmas 2026",
  "rounds": [
    {
      "name": "Round 1",
      "dailyDoubles": 1,
      "categories": [
        { "name": "Animals", "clues": [
          { "value": 100, "clue": "Shown on the TV", "answer": "Shown to the quizmaster" },
          { "value": 200, "clue": "...", "answer": "...", "dailyDouble": true }
        ]}
      ]
    }
  ],
  "final": { "name": "Final Round", "category": "Holidays", "clue": "...", "answer": "..." }
}
```

- Any number of rounds, categories and clues; values are whatever you set per clue.
- `dailyDoubles: N` places N random Daily Doubles (never on the first row) unless you flag clues with `"dailyDouble": true` yourself.
- `final` is optional; its `name` (default "Final Round") is what the screens call it. Round `name`s and the game `title` are shown on the TV too.

Join screen shows a QR code (vendored [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator), MIT) that opens the phone page with the room code filled in.

## Dev

```
npm test        # engine tests (node:test)
npm run serve   # http://localhost:8124
```

`js/engine.js` is the whole game (pure reducer + views); `js/host.js` is the TV,
`js/client.js` the phones, `js/net.js` the PeerJS transport.
