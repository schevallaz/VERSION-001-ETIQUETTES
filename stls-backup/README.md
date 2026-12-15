# Agent de sauvegarde STLS (NAS DS918+)

Ce petit programme tourne en continu sur le NAS, dans Docker. Il écrit les sauvegardes du TMS dans un dossier partagé du NAS. Le TMS (Paramètres › Maintenance › 💾 Sauvegardes) sert à le régler, à lui donner des ordres et à suivre son travail.

## Ce qu'il fait

| Opération | Quand | Fichier |
|---|---|---|
| **Sauvegarde quotidienne** : activité du jour (tournées, BL, preuves de livraison avec photos et signatures, ramasses, dérogations) et, si l'option est cochée, une copie complète de la base sans les photos | chaque jour à l'heure réglée (23:00 par défaut). Si le NAS était éteint, elle est rattrapée à son redémarrage, jusqu'à 3 jours en arrière | `daily_2026-12-15.zip` |
| **BACKUP** des données terminées d'une période : BL livrés, retournés ou annulés, tournées terminées, preuves du livreur, commandes sorties, journaux | automatiquement le 1er du mois pour le mois écoulé, ou à la demande depuis le TMS (mois, trimestre, période libre) | `backup_2026-11.zip` ou `backup_2026-10-01_au_2026-12-31.zip` |
| **Purge** de la base active | **jamais automatiquement** : seulement sur demande d'un administrateur, avec la confirmation tapée « PURGER » | — |
| **Restauration**, complète ou par période, en fusion ou en écrasement, avec un rapport d'intégrité | sur demande d'un administrateur, avec la confirmation tapée « RESTAURER » | — |
| **Contrôle d'intégrité** (SHA-256) de toutes les archives | chaque dimanche, et à la demande | — |

Chaque archive est accompagnée de deux fichiers :
- `nom.zip.sha256` : son empreinte ;
- `nom.zip.info.json` : son résumé.

Dans chaque archive, `consulter.html` permet de **lire le contenu sans rien restaurer** : décompresse l'archive sur un PC et ouvre ce fichier.

Chaque opération est inscrite dans le journal (date, heure, auteur, contenu, résultat), visible dans le TMS.

Garanties de la purge :
- seuls les documents **identiques** à l'archive sont supprimés : un document modifié depuis l'archivage est conservé ;
- le journal des suppressions n'est jamais purgé ;
- une archive qui échoue au contrôle d'intégrité ne peut servir ni à purger ni à restaurer.

## Installation (une seule fois)

### 1. Dossier partagé
Dans DSM › Panneau de configuration › **Dossier partagé**, crée le dossier `STLS-Backup` sur le volume 1.

Conseil : ajoute ce dossier à une tâche **Hyper Backup** vers l'autre NAS ou vers un disque USB. Tu auras ainsi une seconde copie hors de cette machine.

### 2. Clé du compte de service Firebase
1. Console Firebase › projet `gestion-depot-de9a4` › ⚙️ Paramètres du projet › **Comptes de service** › « Générer une nouvelle clé privée ».
2. Avec File Station, dépose le fichier JSON téléchargé dans `/volume1/docker/stls-backup/secrets/` et renomme-le `compte-service.json`.
3. Supprime-le ensuite de ton PC (dossier Téléchargements).

⚠ Cette clé donne un accès complet à la base. Ne l'envoie à personne, ne la mets **jamais** dans GitHub. Le fichier `.gitignore` de ce dossier l'exclut déjà.

### 3. Lancer l'agent (SSH, port 2298)
```sh
ssh -p 2298 ton-compte-dsm@ip-du-nas
cd /volume1/docker
sudo git clone https://github.com/schevallaz/VERSION-001-ETIQUETTES.git stls-tms
cd stls-tms/stls-backup
sudo docker-compose up -d --build
sudo docker logs -f stls-backup        # Ctrl+C pour quitter l'affichage
```
Dans les journaux, la ligne `agent de sauvegarde 1.0.0 — dossier /backup` doit apparaître. Côté TMS, Paramètres › Sauvegardes › 📡 État doit afficher « 🟢 Agent en ligne ».

### 4. Règles Firestore
Publie `regles-firestore-v26.txt`, à la racine du dépôt, dans Console Firebase › Firestore › Règles.

## Mise à jour
```sh
cd /volume1/docker/stls-tms && sudo git pull
cd stls-backup && sudo docker-compose up -d --build
```

## Changer de disque
Le TMS règle seulement le **sous-dossier**, à l'intérieur du dossier monté. Pour écrire sur un autre disque, par exemple un disque USB branché sur le NAS (`/volumeUSB1/usbshare`), modifie la première ligne `volumes:` de `docker-compose.yml` :
```yaml
      - /volumeUSB1/usbshare/STLS-Backup:/backup
```
Relance ensuite avec `sudo docker-compose up -d`.

Si le disque n'est pas branché, ou s'il est plein ou en lecture seule, l'agent le signale. Le TMS affiche alors « Disque externe indisponible » avec un bouton « Relancer la sauvegarde ».

## Repartir de zéro après une perte
1. Réinstalle l'agent (étapes 2 et 3).
2. Dans le TMS, Paramètres › Sauvegardes › ♻️ Restauration : choisis la dernière `daily_…` (copie complète de la base) en mode **fusion**.
3. Restaure ensuite les `backup_…` dont tu as besoin.

Le rapport affiché après chaque restauration compte les documents par type et vérifie les références : BL → tournée, tournée → lien chauffeur, preuve → photo, commande → BL.

## Tests
```sh
npm install && npm test
```
Les tests tournent sur une fausse base en mémoire. Ils couvrent la sauvegarde quotidienne, le BACKUP, le contrôle d'une archive corrompue, la purge, la restauration, le disque absent et les demandes du TMS.
