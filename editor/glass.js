import * as THREE from 'three';

export class GlassMaterial {
    static environment = null;

    static getGlassType(material) {
        const name = (material?.name || '')
            .trim()
            .toLowerCase();

        if (/^glass-border(?:\.|$)/.test(name)) return 'border';
        if (/^glass(?:\.|$)/.test(name)) return 'glass';

        return null;
    }

    static getGlassEnvironment() {
        if (GlassMaterial.environment) return GlassMaterial.environment;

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

        GlassMaterial.environment = new THREE.CanvasTexture(canvas);

        GlassMaterial.environment.name = 'MuseumGlassEnvironment';
        GlassMaterial.environment.mapping = THREE.EquirectangularReflectionMapping;
        GlassMaterial.environment.colorSpace = THREE.SRGBColorSpace;
        GlassMaterial.environment.needsUpdate = true;

        return GlassMaterial.environment;
    }

    static configureGlassMaterial(material) {
        const type = this.getGlassType(material);

        if (!type || !material.isMeshStandardMaterial) {
            return material;
        }

        material.userData.museumGlass = type;

        material.envMap = this.getGlassEnvironment();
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
}
