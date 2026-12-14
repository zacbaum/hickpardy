# Buzzer Board

A family quiz-board game: the laptop (on the TV) is the board, phones are buzzers.
Static site on GitHub Pages; devices talk peer-to-peer via PeerJS (free public
broker), so every device needs internet.

Live: https://zacbaum.github.io/buzzer-board/

## Playing

1. **Laptop → TV:** open `/host.html`, pick a game (or load a JSON file from the laptop), **Create room**.
2. **Players:** open the site on a phone, enter the 4-letter room code and a name (a team can share one phone under a team name).
3. **Quizmaster:** joins the same way with **I'm the quizmaster** ticked. Their phone shows the answer, the board (★ = Double Down), ✓/✗ buttons and score adjustments. The TV never shows answers until they're revealed.
4. Laptop fallback: click tiles, use the small control bar, or keys **C** correct · **X** wrong · **R** reveal · **Space** continue. Click a score to edit it.

Rules as implemented:
- Buzzers are live as soon as a clue shows; first buzz to reach the laptop wins.
- Wrong answer: lose the value, locked out, buzzers reopen for everyone else.
- Correct answer: gain the value and pick next. Next round starts with the lowest score picking.
- Double Down: only the picker answers; wager up to their score or the round's top value, whichever is more.
- Final Round: players above zero wager secretly on their phones, type answers, revealed lowest score first.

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
      "doubleDowns": 1,
      "categories": [
        { "name": "Animals", "clues": [
          { "value": 100, "clue": "Shown on the TV", "answer": "Shown to the quizmaster" },
          { "value": 200, "clue": "...", "answer": "...", "doubleDown": true }
        ]}
      ]
    }
  ],
  "final": { "category": "Holidays", "clue": "...", "answer": "..." }
}
```

- Any number of rounds, categories and clues; values are whatever you set per clue.
- `doubleDowns: N` places N random Double Downs (never on the first row) unless you flag clues with `"doubleDown": true` yourself.
- `final` is optional.

## Dev

```
npm test        # engine tests (node:test)
npm run serve   # http://localhost:8124
```

`js/engine.js` is the whole game (pure reducer + views); `js/host.js` is the TV,
`js/client.js` the phones, `js/net.js` the PeerJS transport.
