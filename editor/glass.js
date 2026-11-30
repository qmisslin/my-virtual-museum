import * as THREE from 'three';

let environment = null;

export function getGlassType(material) {
    const name = (material?.name || '')
        .trim()
        .toLowerCase();

    if (/^glass-border(?:\.|$)/.test(name)) return 'border';
    if (/^glass(?:\.|$)/.test(name)) return 'glass';

    return null;
}

export function getGlassEnvironment() {
    if (environment) return environment;

    const canvas = document.createElement('canvas');

    canvas.width = 1024;
    canvas.height = 512;

    const context = canvas.getContext('2d');

    const gradient = context.createLinearGradient(
        0, 0, 0, canvas.height
    );

    gradient.addColorStop(0, '#d5d5d5');
    gradient.addColorStop(0.35, '#606060');
    gradient.addColorStop(0.65, '#404040');
    gradient.addColorStop(1, '#202020');

    context.fillStyle = gradient;
    context.fillRect(0, 0, canvas.width, canvas.height);

    // Simulate indoor ceiling lights.
    context.fillStyle = '#ffffff';

    context.fillRect(80, 65, 180, 55);
    context.fillRect(390, 45, 220, 65);
    context.fillRect(760, 65, 180, 55);

    // Simulate bright wall surfaces.
    context.fillStyle = '#bfc7cc';

    context.fillRect(120, 170, 100, 180);
    context.fillRect(520, 150, 140, 200);
    context.fillRect(850, 180, 80, 160);

    environment = new THREE.CanvasTexture(canvas);

    environment.name = 'MuseumGlassEnvironment';
    environment.mapping = THREE.EquirectangularReflectionMapping;
    environment.colorSpace = THREE.SRGBColorSpace;
    environment.needsUpdate = true;

    return environment;
}

export function configureGlassMaterial(material) {
    const type = getGlassType(material);

    if (!type || !material.isMeshStandardMaterial) {
        return material;
    }

    material.userData.museumGlass = type;

    material.envMap = getGlassEnvironment();
    material.envMapIntensity = 1.5;

    material.depthTest = true;
    material.depthWrite = type === 'border';

    if (type === 'glass') {
        material.side = THREE.DoubleSide;
    }

    material.transparent = type === 'glass';
    material.blending = THREE.NormalBlending;
    material.alphaTest = 0;
    material.alphaHash = false;
    material.alphaToCoverage = false;

    if (material.isMeshPhysicalMaterial) {
        material.transmission = 0;
        material.transmissionMap = null;
    }

    if (type === 'border') {
        material.opacity = 1;
        material.alphaMap = null;
    }

    material.needsUpdate = true;

    return material;
}