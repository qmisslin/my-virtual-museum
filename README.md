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

### Player

- Chargement des musées au format GLB.
- Matériaux unlit optimisés pour les lightmaps.
- Matériaux transparents et réflexions HDRI.
- Glows émissifs instanciés orientés vers la caméra.
- GPU instancing.
- Frustum culling individuel des instances.
- Rendu sans éclairage dynamique ni post-processing.
- Navigation à la première personne sur ordinateur et mobile.
- Bibliothèques JavaScript indépendantes et minifiées.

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
│   ├── environment.hdr
│   └── museum.glb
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

Compiler l'ensemble du projet :

```bash
npm run build
```

Compiler uniquement l'éditeur :

```bash
npm run build:editor
```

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
    environmentUrl: './environment.hdr'
});

const museum = await loader.load('./museum.glb');
```

### Optimisation de la visibilité

La gestion de la visibilité est indépendante du loader et reste facultative.

```javascript
import { MuseumVisibility } from './js/visibility.min.js';

const visibility = new MuseumVisibility(museum);

renderer.setAnimationLoop(() => {
    visibility.update(camera, renderer);
    renderer.render(scene, camera);
});
```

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
| Escape | Pause |

### Mobile

| Contrôle | Action |
|---|---|
| Joystick virtuel | Déplacement |
| Glissement tactile | Orientation de la caméra |
| Bouton pause | Pause |

## Technologies

- [Three.js](https://threejs.org/)
- [glTF 2.0](https://www.khronos.org/gltf/)
- [Blender](https://www.blender.org/)
- [Vite](https://vite.dev/)
- [esbuild](https://esbuild.github.io/)
- [WebGL](https://www.khronos.org/webgl/)
