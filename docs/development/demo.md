# Démo locale

```bash
npm run demo
```

Ouvrez **http://127.0.0.1:5173/** quand « Démo prête » s'affiche. **Ctrl+C** arrête tout. Arrêtez d'abord l'application normale si elle tourne : la démo utilise les mêmes ports.

La démo a sa propre base (`.wrangler/demo`), remise à neuf à chaque lancement ; la base habituelle n'est jamais touchée. Les trois projets sont fictifs. Aucun fournisseur n'est appelé.

Les réponses sont **simulées** : la vraie recherche trouve les passages avec les mots de la question, dans les seuls documents des projets choisis, et la réponse les cite sans rien rédiger. Elle permet de juger le parcours, pas la qualité des futures réponses.

## À essayer

| Pour voir | Faites ceci |
| --- | --- |
| Une réponse avec ses sources | « Quels objets dans les réserves ? » |
| Des réponses limitées à des projets | Choisissez un projet avec « + Ressources », puis reposez la question |
| Aucun passage trouvé | « Bonjour » |
| Une demande de précision | Une question contenant le mot « précision » |
| Un échec, puis « Réessayer » | Une question contenant le mot « panne » |
| Une longue attente (12 s), pour recharger la page pendant ce temps | Une question contenant le mot « lent » |

Pendant que la démo tourne, simulez une republication depuis un autre terminal :

```bash
npm run demo -- retirer    # « Repérage en réserve » n'est plus proposé
npm run demo -- renommer   # les noms commencent par « Renommé »
npm run demo -- initial    # retour aux trois projets
```

La page s'en aperçoit au prochain envoi (la question n'est pas envoyée ; cliquez sur « Vérifier à nouveau ») ou à un rechargement. D'ici là, « + Ressources » montre encore l'ancienne liste.
