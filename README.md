# My Virtual Museum

Un éditeur et un moteur de visualisation de musées virtuels 3D open source basé sur Three.js, optimisé pour le rendu mobile et conçu pour une future intégration WebXR.

## Démonstrations

- [Éditeur de musée](https://qmisslin.github.io/my-virtual-museum/editor/)
- [Visiter le musée virtuel](https://qmisslin.github.io/my-virtual-museum/player/)
- [Inspecteur GLB](https://qmisslin.github.io/my-virtual-museum/player/inspect.html)

## Fonctionnalités

### Éditeur

- Construction de musées à partir d'une bibliothèque d'assets modulaires.
- Importation et exportation au format GLB.
- Light baking GPU par rastérisation UV.
- Calcul des ombres et de l'ambient occlusion.
- Génération automatique de lightmaps monochromes multipages.
- Mutualisation des géométries, matériaux et textures.
- Compression automatique des textures en WebP.
- Export des instances via l'extension `EXT_mesh_gpu_instancing`.
- Atlas SVG commun aux templates et aux panneaux d'information.
- Chargement d'œuvres GLB externes sur des quads d'ancrage utilisant le matériau artwork.
- Parentage automatique des œuvres à leur asset support.
- Nommage des templates et des infos indépendamment des œuvres.
- Définition du point de départ du joueur via un marqueur 3D permanent.

### Player

- Chargement des musées au format GLB.
- Matériaux unlit optimisés pour les lightmaps.
- Matériaux transparents et réflexions HDRI.
- Glows émissifs instanciés orientés vers la caméra.
- GPU instancing.
- Frustum culling individuel des instances.
- Rendu sans éclairage dynamique ni post-processing.
- Navigation à la première personne sur ordinateur et mobile.
- Position et orientation initiales définies depuis l'éditeur.
- Chargement automatique des œuvres externes.
- Chargement local des musées, œuvres et atlas SVG par glisser-déposer.
- Remplacement du musée sans rechargement de la page.
- Rasterisation haute définition de l'atlas SVG.
- Panneaux d'information 3D transparents avec apparition progressive.
- Bibliothèques JavaScript indépendantes et minifiées.

## Matériaux et exclusions du baking

Les noms des matériaux peuvent contenir des suffixes permettant de désactiver certaines contributions au baking.

| Suffixe | Comportement |
|---|---|
| `.no-ao` | Désactive la génération et la réception de l'ambient occlusion |
| `.no-shadow` | Désactive la génération et la réception des ombres |

Les suffixes sont séparés par des points, cumulables et insensibles à la casse.

Exemples :

- `rope.no-ao`
- `metal.no-shadow`
- `fabric.no-ao.no-shadow`
- `fabric.no-shadow.no-ao`

Les suffixes numériques automatiquement ajoutés par Blender, comme `.001`, sont également pris en charge.

Aucun nom de matériau ne déclenche automatiquement une exclusion.

Les exclusions affectent uniquement le baking. Les géométries, matériaux et textures restent exportés normalement.

## Architecture

```text
.
├── editor/
│   ├── assets/           # Blender resources and GLB asset library
│   ├── index.html
│   └── ...
├── player/
│   ├── src/              # Library source files
│   ├── js/
│   │   ├── loader.min.js
│   │   └── visibility.min.js
│   ├── app.js
│   ├── index.html
│   ├── inspect.html
│   └── assets/
│       ├── environment.hdr
│       ├── museum.glb
│       ├── museum-src.glb
│       ├── template.svg
│       └── ...
├── package.json
└── README.md
```

## Installation

```bash
git clone https://github.com/qmisslin/my-virtual-museum.git
cd my-virtual-museum
npm install
```

## Développement

Lancer le serveur de développement :

```bash
npm run dev
```

- Éditeur : http://localhost:5173/editor/
- Player : http://localhost:5173/player/
- Inspecteur : http://localhost:5173/player/inspect.html

## Compilation

Compiler les bibliothèques du player :

```bash
npm run build
```

L'éditeur utilise directement ses sources ES Modules, sans compilation.

Générer uniquement les bibliothèques du player :

```bash
npm run build:player
```

Les bibliothèques du player sont générées dans `player/js/` au format ES Module minifié. Three.js reste une dépendance externe afin de permettre leur intégration dans un projet existant.

## Intégration dans un projet Three.js

### Bibliothèques

| Bibliothèque | Description |
|---|---|
| [loader.min.js](https://qmisslin.github.io/my-virtual-museum/player/js/loader.min.js) | Chargement GLB, matériaux, lightmaps et glows |
| [visibility.min.js](https://qmisslin.github.io/my-virtual-museum/player/js/visibility.min.js) | Optimisation optionnelle de la visibilité des instances |

### Chargement d'un musée

Le loader utilise le renderer et la scène Three.js de l'application hôte, sans créer sa propre boucle de rendu.

```javascript
import { MuseumLoader } from './js/loader.min.js';

const loader = new MuseumLoader(renderer, scene, {
    environmentUrl: './assets/environment.hdr',
    assetsUrl: './assets/'
});

const museum = await loader.load('./assets/museum.glb');
```

### Chargement de fichiers locaux

Le player charge automatiquement le musée publié lors de son ouverture.

Pour tester un autre musée, il est possible de déposer simultanément les fichiers suivants sur la page du player :

- Le fichier GLB du musée.
- Les fichiers GLB des œuvres référencées.
- Le fichier `template.svg` correspondant au musée.

Le musée est identifié par son manifeste GLB. Les œuvres sont associées à leurs emplacements par leur nom de fichier.

Les fichiers sont traités directement dans le navigateur, sans upload ni serveur supplémentaire.

Les ressources locales manquantes ne sont pas remplacées par celles du musée publié. L'environnement HDRI reste chargé depuis le serveur.

Pour retrouver le musée publié, il suffit de recharger la page.

Le chargement local est également accessible depuis la bibliothèque :

```javascript
const museum = await loader.loadFiles(files, progress => {
    console.info(progress);
});
```

`files` peut être un tableau de fichiers ou un `FileList` provenant d'un input ou d'un événement de glisser-déposer.

### Point de départ du joueur

Le point de départ est enregistré dans les métadonnées GLB du musée. Sa position et son orientation sont accessibles après le chargement :

```javascript
const start = loader.start;

if (start) {
    camera.position.fromArray(start.position);
    camera.position.y += 1.65;
    camera.rotation.set(0, start.yaw, 0, 'YXZ');
    camera.updateMatrixWorld(true);
}
```

La position correspond au niveau du sol et le yaw est exprimé en radians autour de l'axe Y.

### Optimisation de la visibilité

La gestion de la visibilité est indépendante du loader et reste facultative.

```javascript
import { MuseumVisibility } from './js/visibility.min.js';

const visibility = new MuseumVisibility(museum);

let previousTime = null;

renderer.setAnimationLoop(time => {
    const delta = previousTime === null
        ? 0
        : (time - previousTime) / 1000;

    previousTime = time;

    loader.info.update(delta);
    visibility.update(camera, renderer);

    renderer.render(scene, camera);
});
```

### Panneaux d'information

Les templates et les infos partagent une texture générée à partir de `assets/template.svg`.

Les panneaux d'information utilisent chacun une région de cet atlas. Ils sont affichés en 3D face à la caméra, sans arrière-plan ajouté.

```javascript
renderer.domElement.addEventListener('click', () => {
    loader.info.interact(camera);
});
```

La méthode `loader.info.update(delta)` doit être appelée dans la boucle de rendu pour gérer les transitions d'opacité.

### Libération des ressources

```javascript
renderer.setAnimationLoop(null);

visibility.restore();
loader.dispose();
```

### Dépendances

- Three.js 0.186.0
- Three GPU Baker 1.0.1 (éditeur uniquement)

## Commandes du player

### Ordinateur

| Touche | Action |
|---|---|
| Z / W | Avancer |
| S | Reculer |
| Q / A | Aller à gauche |
| D | Aller à droite |
| Shift | Courir |
| Souris | Regarder autour de soi |
| Clic gauche | Ouvrir ou fermer un panneau info |
| Escape | Pause |

### Mobile

| Contrôle | Action |
|---|---|
| Joystick virtuel | Déplacement |
| Glissement tactile | Orientation de la caméra |
| Tap | Ouvrir ou fermer un panneau info |
| Bouton pause | Pause |

## Technologies

- [Three.js](https://threejs.org/)
- [glTF 2.0](https://www.khronos.org/gltf/)
- [Blender](https://www.blender.org/)
- [Vite](https://vite.dev/)
- [esbuild](https://esbuild.github.io/)
- [WebGL](https://www.khronos.org/webgl/)
