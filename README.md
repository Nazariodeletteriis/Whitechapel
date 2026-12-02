# Whitechapel

Whitechapel è un gioco da tavolo online di deduzione e movimento nascosto per 2–6 giocatori, ambientato a Londra nel 1888. Un giocatore è **Jack**, che si muove in segreto per le strade e deve tornare al suo covo. Gli altri giocatori comandano **cinque poliziotti** che gli danno la caccia seguendo le tracce che lascia.

Ogni giocatore usa il proprio browser e non serve installare niente. Il server applica le regole e manda a ogni giocatore solo ciò che il suo ruolo può vedere.

## Avvio

Serve Node.js 18 o superiore.

```bash
npm install
npm start          # http://localhost:3188  (porta diversa: PORT=4000 npm start)
npm test           # test del motore delle regole
```

Il server salva le partite in corso in `data/rooms.json`. Se il server si riavvia, le stanze restano.

## Giocare con gli amici

Gli amici devono poter raggiungere il tuo computer. Il modo più semplice è un tunnel gratuito di Cloudflare:

```bash
cloudflared tunnel --url http://localhost:3188
```

Apri tu per primo l'indirizzo `https://….trycloudflare.com` stampato dal comando. Crea la stanza e manda agli altri il link d'invito che compare nella sala d'attesa.

## Come si gioca

1. **Covo.** Jack sceglie in segreto il numero del suo covo.
2. **Preparazione.** Jack preme **POSIZIONA** e le donne vengono messe coperte sui numeri rossi. La polizia dispone le pattuglie, vere e false, sugli incroci. Poi Jack preme **RIVELA**: alcune donne diventano potenziali vittime e le altre lasciano la tavola.
3. **L'ora del delitto.** Jack può colpire subito oppure attendere, fino all'ora V. Ogni volta che attende, la polizia sposta le potenziali vittime e Jack può scoprire una pattuglia.
4. **La caccia.** Jack si muove di nascosto, fino a 15 mosse per notte, e tutto il suo percorso viene annotato nel taccuino segreto. Può muoversi:
   - **a piedi**: un numero vicino lungo le strade. Un poliziotto su un incrocio blocca il passaggio;
   - **in carrozza**: due numeri in una volta, anche oltre i poliziotti;
   - **con la lanterna**: attraversa un vicolo da un capo all'altro.
5. **La polizia.** A ogni turno si muovono prima tutti i poliziotti, ognuno di uno o due incroci, partendo dal Capo della notte, che viene estratto a caso. Poi ogni poliziotto preme **INVESTIGARE** e sceglie fra due azioni:
   - **cerca indizi** sui numeri della sua strada. Se Jack è passato di lì nella notte, il numero diventa verde e la traccia resta visibile;
   - **tenta l'arresto** su un numero. Se Jack è proprio lì, la polizia vince.
6. **La fine.** Jack deve rientrare al covo a piedi entro 15 mosse, in ciascuna delle 4 notti. Se ci riesce tutte le volte vince. Se viene arrestato o non rientra in tempo, vince la polizia.

## Struttura

| Percorso | Contenuto |
|---|---|
| `server/graph.js` | grafo della plancia, ricavato da `server/mappa.json` |
| `server/engine.js` | motore delle regole e viste di gioco, una per ruolo |
| `server/index.js` | server Express e Socket.IO con stanze, rientro e comandi senza duplicati |
| `public/` | client in HTML, CSS e JavaScript, senza nessuno step di build |
| `test/` | test del motore (`node:test`) |

## Licenza

- **Codice**: [MIT](LICENSE).
- **Grafiche e video** (`public/assets/`): © Nazario De Letteriis, tutti i diritti riservati. Le condizioni sono in [LICENSE-ASSETS](public/assets/LICENSE-ASSETS.md).
