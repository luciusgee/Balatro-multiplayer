# Joker Royale

Poker-hand scoring game for 2 to 4 phones. Each player plays from their own deck at the same time. A round is 3 hands; scores add up and the best total takes the round. First to the target number of rounds wins the game. Discards last the whole round.

Play: https://luciusgee.github.io/Balatro-multiplayer/

- Online: one phone creates a room, the others join with the 4-letter code.
- Pass and play: one phone passed round, no signal needed. Add it to your Home Screen and open it once online first so it saves itself.

## How it connects

GitHub Pages only serves static files. Phones connect to each other directly over WebRTC using [PeerJS](https://peerjs.com). The PeerJS public broker introduces the phones; the host's phone runs the game. Keep the host's screen on.

Local test without network: add `?local=1` and open several tabs in one browser.

## Assets

- Playing cards: [Playing Cards Pack](https://opengameart.org/content/playing-cards-pack) by Kenney, CC0
- Joker icons and avatars: [496 pixel art icons for medieval/fantasy RPG](https://opengameart.org/content/496-pixel-art-icons-for-medievalfantasy-rpg) by Henrique Lazarini (7Soul1), CC0
- Font: [Silkscreen](https://kottke.org/plus/type/silkscreen/) by Jason Kottke, SIL Open Font Licence
- PeerJS, MIT

## Tests

`for t in test/*.js; do node $t; done`
