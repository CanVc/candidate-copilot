# Règles de travail — Candidate Copilot

Ces règles s'appliquent à tout agent qui travaille dans ce dépôt (orchestrateur, implémenteur, relecteur, vérificateur), quel que soit le modèle. Elles priment sur un prompt d'orchestration, sauf si le propriétaire demande explicitement autre chose dans la conversation.

## Git

- Le propriétaire travaille seul, sur `main`. Ne crée ni branche de travail ou de story, ni worktree durable.
- Commits locaux seulement. Pas de push, de déploiement ni d'appel à un fournisseur réel sans demande explicite.

## Fichiers temporaires

- Crée tes dossiers temporaires avec `mktemp -d` et supprime-les dès que tu as fini, même après un échec ou une interruption.
- Pour vérifier, lance `npm` et `npx playwright` dans le dépôt. Ne copie jamais un environnement complet (`node_modules`, navigateurs Playwright, `/usr`, image système) pour isoler une vérification.
- Un compte rendu de vérification contient le diff, les commandes, les résultats et les extraits de journaux utiles. Il ne contient ni image ni copie de dépendances.

## Revues

- Au maximum 5 tours de revue par story, puis arrêt et retour au propriétaire. Aucun tour supplémentaire hors BMAD (« reprise technique », autre modèle…) sans un plan qu'il a approuvé.
- Seul un défaut grave bloque : un résultat faux visible, une donnée perdue ou envoyée à tort, ou une interface bloquée, atteignable dans la configuration locale par défaut. Le reste est noté dans `docs/_bmad-output/implementation-artifacts/deferred-work.md`.
- Corrige le candidat existant ; ne le jette pas pour le réécrire. Si plusieurs constats ont la même cause, corrige la cause par une règle et ajoute un test qui vérifie cette règle.
- Pendant les tours, lance seulement les tests ciblés. La suite Playwright complète tourne une fois, sur le candidat final, avec `--global-timeout=0` : la configuration arrête un run au bout de 6 minutes et marque le reste « did not run », ce qui n'est pas un succès.

## Questions au propriétaire

- Parle produit : un scénario concret de ce que voit le visiteur, deux options au plus, une recommandation. Pas de noms d'états ni d'identifiants internes.
- Reste dans le périmètre demandé. Une demande simple ne devient pas un outil ou un chantier sans son accord.

## Conversation : qui décide du sort d'un envoi

- Le serveur décide de ce qu'est devenu un envoi (reçu, en cours, terminé, refusé) ; le navigateur affiche sa réponse.
- N'ajoute pas d'état côté navigateur pour deviner si une requête encore en vol a abouti : demande-le au serveur.
