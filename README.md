# Catalogue de produits avec Express, MongoDB et Redis

L’API importe le catalogue DummyJSON dans MongoDB puis met chaque page en cache pendant 60 secondes. Pour observer le cache, appeler deux fois la même URL et comparer les champs `cache` et `duration`.

## Démarrage local

Prévoir Node.js 22 ou supérieur, npm et un accès Internet pour le premier import. MongoDB et Redis doivent être en cours d’exécution. Si les deux services tournent déjà, passer directement à `npm ci`.

Pour lancer les services manquants avec Docker Desktop, exécuter uniquement les lignes nécessaires dans PowerShell.

```powershell
docker run -d --name mongo-tp -p 127.0.0.1:27017:27017 -v tp-products:/data/db mongo:7
docker run -d --name redis -p 127.0.0.1:6379:6379 redis:7
```

Si le conteneur Redis existe déjà et est arrêté, utiliser `docker start redis`.

Depuis la racine du projet, installer les trois dépendances puis démarrer Express.

```powershell
npm ci
npm start
```

L’API écoute sur http://127.0.0.1:3000. Les variables d’environnement facultatives `MONGO_URI`, `REDIS_URL` et `PORT` remplacent les valeurs par défaut `mongodb://127.0.0.1:27017`, `redis://127.0.0.1:6379` et `3000`.

## Tester dans un second terminal PowerShell

```powershell
$api = "http://127.0.0.1:3000"
Invoke-RestMethod -Method Post "$api/seed/products"
Invoke-RestMethod -Method Post "$api/seed/products"

$url = "$api/products?limit=5&skip=0"
Invoke-RestMethod $url | Select-Object total, limit, skip, cache, duration
Invoke-RestMethod $url | Select-Object total, limit, skip, cache, duration
Invoke-RestMethod "$api/products?limit=5&skip=5" | Select-Object total, limit, skip, cache, duration
```

Sur une base et un cache vides, le premier import insère le catalogue entier. Le second retourne `inserted = 0`. Les trois lectures successives donnent `MISS`, `HIT`, puis `MISS` si elles sont exécutées dans la minute.

## Routes

| Méthode et chemin | Comportement |
| --- | --- |
| `POST /seed/products` | Récupère [tous les produits](https://dummyjson.com/products?limit=0) et renvoie les compteurs `received`, `inserted` et `existing`. |
| `GET /seed/products` | Lance le même import depuis un navigateur pour la démonstration locale. |
| `GET /products?limit=5&skip=10` | Ignore les dix premiers produits triés par identifiant croissant puis en renvoie cinq au maximum. |

Par défaut, `limit=10` et `skip=0`. Les paramètres doivent être des entiers, avec `limit` positif et `skip` positif ou nul. Une valeur invalide produit une erreur HTTP 400. Un échec de téléchargement du catalogue produit une erreur 502.

Chaque lecture réussie renvoie `products`, `total`, `limit`, `skip`, `cache` et `duration`. La durée en millisecondes mesure le traitement côté serveur jusqu’à la construction de la réponse, hors transport réseau vers le client.

## Fonctionnement du cache

- MongoDB utilise la collection `tp_redis.products`. Un index unique sur `id` et des opérations `upsert` avec `$setOnInsert` évitent les doublons et conservent les modifications locales.
- Redis utilise l’URL complète de chaque lecture, paramètres compris. Changer leur ordre produit une autre clé. La route d’import reste hors du cache.
- Sur un `MISS`, Express interroge MongoDB et stocke les données de la page dans Redis. Sur un `HIT`, Express lit directement la page dans Redis. Le temps est recalculé à chaque requête.
- Quand un import ajoute des produits, l’API incrémente la version des clés de cache. Les anciennes pages deviennent immédiatement inaccessibles et expirent automatiquement.

## Tests d’intégration

Avec MongoDB et Redis démarrés, lancer `npm test`. Le test crée une base temporaire, vérifie les deux imports, la conservation des données existantes, la pagination, l’invalidation du cache et les paramètres invalides, puis supprime la base temporaire.

Pour utiliser le catalogue réel à la place des trois produits de test, exécuter dans PowerShell :

```powershell
$env:LIVE = "1"
npm test
Remove-Item Env:LIVE
```
