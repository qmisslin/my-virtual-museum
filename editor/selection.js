import * as THREE from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutlinePass } from 'three/addons/postprocessing/OutlinePass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

export class EditorSelection {
    static MAX_LIGHTS = 8;
    static OUTLINE_COLOR = 0xd87920;
    static HOVER_COLOR = 0xffffff;

    constructor(editor) {
        this.editor = editor;
        this.object = null;
        this.dragging = false;

        this.toolbar = document.getElementById('selection-panel');

        this.composer = new EffectComposer(editor.renderer);
        this.composer.addPass(new RenderPass(editor.root, editor.camera));

        this.outline = this.createOutline(EditorSelection.OUTLINE_COLOR, 3);
        this.hoverOutline = this.createOutline(EditorSelection.HOVER_COLOR, 2);

        this.composer.addPass(this.outline);
        this.composer.addPass(this.hoverOutline);
        this.composer.addPass(new OutputPass());

        this.gizmo = new TransformControls(editor.camera, editor.canvas);

        this.gizmo.setMode('translate');
        this.gizmo.setSpace('world');
        this.gizmo.setSize(0.85);
        this.gizmo.showY = false;

        editor.root.add(this.gizmo.getHelper());

        this.gizmo.addEventListener('dragging-changed', event => {
            this.dragging = event.value;

            if (!event.value) {
                editor.edgePointer = null;
            }
        });


        this.gizmo.addEventListener('objectChange', () => {
            if (
                !this.object ||
                this.object.userData.isMuseumArtwork
            ) {
                return;
            }

            if (this.object.userData.isMuseumStart) {
                this.object.position.y = 0;

                editor.changed();

                return;
            }

            this.object.position.x =
                Math.round(this.object.position.x);

            this.object.position.y = 0;

            this.object.position.z =
                Math.round(this.object.position.z);

            editor.changed();
        });

        document.getElementById('start-translate')
            .addEventListener('click', () => {
                this.setStartMode('translate');
            });

        document.getElementById('start-rotate')
            .addEventListener('click', () => {
                this.setStartMode('rotate');
            });

        document.getElementById('rotate-cw').addEventListener('click', () => this.rotate(true));
        document.getElementById('rotate-ccw').addEventListener('click', () => this.rotate(false));
        document.getElementById('delete-selection').addEventListener('click', () => editor.removeSelection());
    }

    createOutline(color, strength) {
        const pass = new OutlinePass(
            new THREE.Vector2(1, 1),
            this.editor.root,
            this.editor.camera
        );

        pass.visibleEdgeColor.set(color);
        pass.hiddenEdgeColor.set(color);

        pass.downSampleRatio = 1;
        pass.edgeStrength = strength;
        pass.edgeGlow = 0;
        pass.edgeThickness = 1;
        pass.pulsePeriod = 0;

        pass.selectedObjects = [];

        return pass;
    }

    set(root) {
        this.object = root && this.editor.filters.isSelectable(root)
            ? root
            : null;

        this.outline.selectedObjects = this.object ? [this.object] : [];

        this.hover(null);
        this.updateLights();

        this.gizmo.detach();


        const artwork =
            Boolean(this.object?.userData.isMuseumArtwork);

        this.gizmo.setMode('translate');
        this.gizmo.setSpace('world');

        this.gizmo.showX = true;
        this.gizmo.showY = false;
        this.gizmo.showZ = true;

        this.gizmo.enabled = Boolean(
            this.object && !artwork
        );

        if (this.object && !artwork) {
            this.gizmo.attach(this.object);
        }

        this.updateButtons();

        this.toolbar.hidden = !this.object;

        this.editor.onUpdate?.();
    }


    setStartMode(mode) {
        if (
            !this.object?.userData.isMuseumStart ||
            this.dragging
        ) {
            return;
        }

        if (
            mode !== 'translate' &&
            mode !== 'rotate'
        ) {
            return;
        }

        const rotating = mode === 'rotate';

        this.gizmo.detach();

        this.gizmo.setMode(mode);
        this.gizmo.setSpace('world');

        this.gizmo.showX = !rotating;
        this.gizmo.showY = rotating;
        this.gizmo.showZ = !rotating;

        this.gizmo.setTranslationSnap(null);
        this.gizmo.setRotationSnap(null);

        this.gizmo.attach(this.object);

        this.updateButtons();
    }

    updateButtons() {
        const artwork = Boolean(
            this.object?.userData.isMuseumArtwork
        );

        const start = Boolean(
            this.object?.userData.isMuseumStart
        );

        const rotateLeft =
            document.getElementById('rotate-ccw');

        const rotateRight =
            document.getElementById('rotate-cw');

        const remove =
            document.getElementById('delete-selection');

        const translate =
            document.getElementById('start-translate');

        const rotate =
            document.getElementById('start-rotate');

        rotateLeft.hidden = artwork || start;
        rotateRight.hidden = artwork || start;

        remove.hidden = start;

        translate.hidden = !start;
        rotate.hidden = !start;

        const translating =
            start && this.gizmo.mode === 'translate';

        const rotating =
            start && this.gizmo.mode === 'rotate';

        translate.classList.toggle(
            'active',
            translating
        );

        rotate.classList.toggle(
            'active',
            rotating
        );

        translate.setAttribute(
            'aria-pressed',
            String(translating)
        );

        rotate.setAttribute(
            'aria-pressed',
            String(rotating)
        );
    }

    updateLights() {

        let count = 0;

        for (const instance of this.editor.instances) {
            this.editor.filters.traverseMuseum(instance, node => {
                if (!node.isSpotLight || !node.userData.isMuseumSpot) return;

                const enabled = instance === this.object &&
                    count < EditorSelection.MAX_LIGHTS;

                if (!enabled && node.visible && node.shadow) {
                    node.shadow.dispose();
                    node.shadow.map = null;
                    node.shadow.mapPass = null;
                }

                if (enabled) {
                    count++;
                    node.shadow.needsUpdate = true;
                }

                node.visible = enabled;
            });
        }
    }

    hover(root) {
        this.hoverOutline.selectedObjects =
            root && root !== this.object ? [root] : [];
    }

    rotate(clockwise) {
        if (
            !this.object ||
            this.dragging ||
            this.object.userData.isMuseumArtwork ||
            this.object.userData.isMuseumStart
        ) {
            return;
        }

        this.object.rotation.y += clockwise
            ? -Math.PI / 2
            : Math.PI / 2;

        this.editor.changed();
    }

    updateToolbar() {
        if (!this.object) {
            this.toolbar.hidden = true;
            return;
        }

        const point = this.object.getWorldPosition(new THREE.Vector3());

        point.project(this.editor.camera);

        if (
            point.x < -1 || point.x > 1 ||
            point.y < -1 || point.y > 1 ||
            point.z < -1 || point.z > 1
        ) {
            this.toolbar.hidden = true;
            return;
        }

        const rect = this.editor.canvas.getBoundingClientRect();

        this.toolbar.hidden = false;

        const x = rect.left + (point.x + 1) * rect.width / 2;
        const y = rect.top + (1 - point.y) * rect.height / 2;

        this.toolbar.style.left = x + 'px';
        this.toolbar.style.top = (y - 12) + 'px';
    }

    resize(width, height) {
        this.composer.setSize(width, height);
    }

    render() {
        this.composer.render();
        this.updateToolbar();
    }
}
