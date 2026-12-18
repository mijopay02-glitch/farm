# MIJO GAMEPAD (manette PSP web)

Une page HTML/CSS/JS sans dépendance. Elle envoie les appuis au récepteur par WebSocket.
**La page ne peut pas simuler de touches dans PPSSPP.** Sans récepteur, rien ne bouge dans le jeu.

## Essayer la page (mode démo)
1. Copie le dossier sur un appareil qui sert des fichiers en HTTP, puis lance : `python3 -m http.server 8080`
2. Sur le téléphone (même Wi-Fi) : `http://IP-DE-L-APPAREIL:8080`
3. Réglages > coche « Mode démonstration » : les boutons s’animent et chaque message s’affiche en bas.
   (Ouvre la page en **http**, pas https : un navigateur refuse ws:// depuis une page https.)

## Protocole WebSocket (version 1)
Un message = un objet JSON texte. Adresse : `ws://IP:8765` (port modifiable). Champ `t` = horodatage en ms.

| Client → récepteur | Exemple |
|---|---|
| Bienvenue | `{"type":"HELLO","client":"universal-web-gamepad","version":1}` |
| Appui | `{"type":"PRESS","button":"CROSS","key":"ArrowDown"}` |
| Relâchement | `{"type":"RELEASE","button":"CROSS","key":"ArrowDown"}` |
| Joystick | `{"type":"ANALOG","x":0.5,"y":-0.7,"keys":{"up":"KeyD","down":"Space","left":"","right":""}}` |
| Tout relâcher | `{"type":"RELEASE_ALL"}` |
| Pulsation (chaque seconde) | `{"type":"PING"}` |

- `button` : UP DOWN LEFT RIGHT CIRCLE CROSS SQUARE TRIANGLE START SELECT L R HOME.
- `key` : nom de touche tel que réglé dans la page (Num8, ArrowDown, Enter, ShiftRight, CtrlLeft, KeyD, Space…). Le récepteur le traduit en touche réelle.
- `ANALOG` : `x` de -1 (gauche) à 1 (droite), `y` de -1 (haut) à 1 (bas), zone morte déjà appliquée. Envoyé à chaque changement, `0,0` au repos. Les `keys` indiquent les touches à simuler pour chaque direction.
- Récepteur → client (facultatif) : `{"type":"HELLO_ACK","receiver":"nom"}`.

### Règles pour le récepteur
- Appui répété sur un bouton déjà enfoncé : ignorer.
- **Relâcher toutes les touches** à la fermeture du socket, sur `RELEASE_ALL`, ou si aucun message (PING compris) n’arrive depuis 3 secondes.
- La page n’envoie `PRESS`/`RELEASE` que lors d’un vrai changement d’état.

## Joystick (version améliorée)
- **Joystick flottant** (réglable) : l’anneau apparaît là où le pouce se pose, la course est donc la même dans les quatre directions.
- La valeur 100 % est atteinte après un déplacement de 31 % du diamètre de l’anneau, et le bouton suit le doigt 1:1.
- Calcul radial (zone morte puis sensibilité sur la longueur du vecteur) : aucune direction n’est favorisée, diagonales comprises.
- Envoi immédiat à chaque mouvement, au plus tous les 8 ms (environ 125 messages par seconde), `0,0` envoyé dès que le doigt se lève.
- Croix directionnelle à diagonales ; le doigt peut glisser d’un bouton ○✕□△ à l’autre.
- Réglages enregistrés dans le navigateur (`localStorage`). Le protocole ci-dessus est inchangé.
