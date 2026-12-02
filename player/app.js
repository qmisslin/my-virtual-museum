import * as THREE from 'three';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import { MuseumLoader } from './js/loader.min.js';
import { MuseumVisibility } from './js/visibility.min.js';

export class MuseumPlayer {
    static HEIGHT = 1.65;

    static MOBILE_PIXEL_RATIO = 1;
    static MOBILE_TEMPLATE_RESOLUTION = 2048;
    static DESKTOP_TEMPLATE_RESOLUTION = 4096;
    static RETICLE_UPDATE_INTERVAL = 1000 / 15;
    static SPEED = 3;
    static SPRINT_MULTIPLIER = 1.75;
    static GROUND_LEVEL = 0;
    static SPAWN_POSITION = [0, 0, 0];
    static SPAWN_YAW = 0;

    // Desktop controls
    static MOUSE_SENSITIVITY = 0.8;

    // Mobile controls
    static TOUCH_SENSITIVITY = 0.004;
    static JOYSTICK_SIZE = 140;
    static JOYSTICK_KNOB_SIZE = 56;
    static JOYSTICK_DEAD_ZONE = 0.08;
    static JOYSTICK_OPACITY = 0.65;
    static JOYSTICK_MARGIN = 24;
    static MOBILE_SPEED_MULTIPLIER = 1;

    constructor() {
        this.canvas = document.getElementById('scene');
        this.overlay = document.getElementById('overlay');
        this.startButton = document.getElementById('start');
        this.status = document.getElementById('status');
        this.reticle = document.getElementById('reticle');

        this.reticleLastUpdate = -Infinity;
        this.reticleMatrix = new THREE.Matrix4();
        this.reticleModel = null;
        this.lookTravel = 0;

        this.isMobile = this.detectMobile();

        this.scene = new THREE.Scene();
        this.scene.background = new THREE.Color(0x000000);

        this.camera = new THREE.PerspectiveCamera(
            75,
            1,
            0.05,
            250
        );

        this.controls = new PointerLockControls(
            this.camera,
            this.canvas
        );

        this.controls.pointerSpeed = MuseumPlayer.MOUSE_SENSITIVITY;
        this.controls.minPolarAngle = 0.01;
        this.controls.maxPolarAngle = Math.PI - 0.01;

        this.renderer = new THREE.WebGLRenderer({
            canvas: this.canvas,
            antialias: !this.isMobile,
            alpha: false,
            powerPreference: 'high-performance'
        });

        this.renderer.setPixelRatio(
            Math.min(
                window.devicePixelRatio || 1,
                this.isMobile
                    ? MuseumPlayer.MOBILE_PIXEL_RATIO
                    : MuseumVisibility.MAX_PIXEL_RATIO
            )
        );

        this.renderer.outputColorSpace = THREE.SRGBColorSpace;
        this.renderer.toneMapping = THREE.NoToneMapping;
        this.renderer.shadowMap.enabled = false;

        this.loader = this.createLoader(
            this.scene
        );

        this.onResize = () => this.resize();

        window.addEventListener('resize', this.onResize);

        this.keys = new Set();
        this.direction = new THREE.Vector2();
        this.joystickDirection = new THREE.Vector2();
        this.lookRotation = new THREE.Euler(0, 0, 0, 'YXZ');

        this.loaded = false;
        this.active = false;
        this.loading = false;
        this.contextLost = false;

        this.trackedModel = null;
        this.visibility = null;

        this.dragDepth = 0;

        this.dropOverlay =
            document.getElementById('drop-overlay');

        this.dropMessage =
            document.getElementById('drop-message');

        this.dropHint =
            document.getElementById('drop-hint');

        this.mobileControls = null;
        this.joystick = null;
        this.joystickKnob = null;
        this.pauseButton = null;

        this.joystickPointerId = null;
        this.lookPointerId = null;

        this.lookX = 0;
        this.lookY = 0;

        this.resetPosition();

        if (this.isMobile) {
            this.createMobileControls();
        }

        this.attachEvents();
        this.attachDropEvents();
        this.attachContextEvents();
    }

    detectMobile() {
        return (
            window.matchMedia('(pointer: coarse)').matches ||
            (
                navigator.maxTouchPoints > 0 &&
                window.matchMedia('(hover: none)').matches
            )
        );
    }

    createLoader(scene, configureToneMapping = true) {
        return new MuseumLoader(
            this.renderer,
            scene,
            {
                environmentUrl: './assets/environment.hdr',
                assetsUrl: './assets/',
                templateResolution: this.isMobile
                    ? MuseumPlayer.MOBILE_TEMPLATE_RESOLUTION
                    : MuseumPlayer.DESKTOP_TEMPLATE_RESOLUTION,
                configureToneMapping
            }
        );
    }

    async start() {
        // Start rendering only after the museum is fully loaded.

        await this.loadMuseum();
    }

    updateLoadingProgress(progress) {
        if (this.contextLost) return;

        const percentage = THREE.MathUtils.clamp(
            Math.round(progress * 100),
            0,
            100
        );

        this.status.textContent =
            'Loading museum... ' +
            percentage +
            '%';
    }

    getReadyMessage(loader) {
        const report = loader.loadReport;

        const messages = ['Museum ready'];

        if (!report) {
            return messages.join(' - ');
        }

        if (report.local) {
            messages.push('Local files');
        }

        const missingArtworks =
            report.artworksRequested -
            report.artworksLoaded;

        if (missingArtworks > 0) {
            messages.push(
                missingArtworks +
                ' artwork placements unavailable'
            );
        }

        if (
            report.templateRequired &&
            !report.templateLoaded
        ) {
            messages.push('Template SVG unavailable');
        }

        return messages.join(' - ');
    }

    async loadMuseum(files = null) {
        if (this.loading || this.contextLost) return false;

        this.loading = true;

        this.stopRendering();
        this.pause();

        this.loaded = false;

        this.startButton.disabled = true;

        this.startButton.textContent =
            'Enter museum';

        this.dropHint.textContent =
            'Loading museum...';

        this.status.textContent = files
            ? 'Inspecting local files...'
            : 'Loading museum...';

        // Build the replacement scene independently.
        // Keep the previous museum available on failure.

        const stagingScene = new THREE.Scene();

        const candidate = this.loader.model
            ? this.createLoader(stagingScene, false)
            : this.loader;

        let committed = false;

        try {
            const onProgress = progress => {
                this.updateLoadingProgress(progress);
            };

            if (files) {
                await candidate.loadFiles(
                    files,
                    onProgress
                );
            } else {
                await candidate.load(
                    './assets/museum.glb',
                    onProgress
                );
            }

            if (!candidate.model) {
                throw new Error(
                    'Museum loading returned no model'
                );
            }

            // Commit the new scene only after successful
            // geometry, lightmap and artwork loading.

            const previous = this.loader;

            this.scene.add(candidate.model);

            candidate.scene = this.scene;

            candidate.model.updateMatrixWorld(true);

            if (candidate.renderSettings) {
                this.renderer.toneMapping =
                    candidate.renderSettings.toneMapping;

                this.renderer.toneMappingExposure =
                    candidate.renderSettings.toneMappingExposure;
            }

            candidate.configureToneMapping = true;

            this.loader = candidate;

            committed = true;

            this.trackedModel = null;
            this.visibility = null;

            if (previous !== candidate) {
                previous.dispose();
            }

            // Release cached render lists referencing
            // resources from the previous museum.

            this.renderer.renderLists.dispose();

            this.resetPosition();
            this.resetInputs();

            this.reticleLastUpdate = -Infinity;
            this.reticleModel = null;

            this.reticle.classList.remove('is-info');

            this.loaded = true;

            this.status.textContent =
                this.getReadyMessage(candidate);

            this.startButton.textContent =
                'Enter museum';

            return true;
        } catch (error) {
            if (!committed) {
                candidate.dispose();
            }

            this.loaded = Boolean(
                this.loader.model
            );

            this.status.textContent =
                'Error: ' + error.message;

            this.startButton.textContent = this.loaded
                ? 'Resume'
                : 'Enter museum';

            console.error(
                '[Museum] Loading failed:',
                error
            );

            return false;
        } finally {
            this.loading = false;

            this.startButton.disabled =
                !this.loaded || this.contextLost;

            this.dropHint.textContent =
                'Drop museum GLB, artwork GLBs and template.svg here';

            this.hideDropOverlay();

            if (this.contextLost) {
                this.status.textContent =
                    'WebGL context lost. Waiting for recovery...';
            } else if (this.loaded) {
                this.startRendering();
            }
        }
    }

    attachContextEvents() {
        this.canvas.addEventListener(
            'webglcontextlost',
            event => {
                // Allow the browser to restore the WebGL context.

                event.preventDefault();

                this.contextLost = true;

                this.stopRendering();
                this.pause();

                this.startButton.disabled = true;

                this.status.textContent =
                    'WebGL context lost. Waiting for recovery...';

                console.warn('[Museum] WebGL context lost', {
                    mobile: this.isMobile,
                    loading: this.loading,

                    pixelRatio:
                        this.renderer.getPixelRatio(),

                    geometries:
                        this.renderer.info.memory.geometries,

                    textures:
                        this.renderer.info.memory.textures
                });
            }
        );

        this.canvas.addEventListener(
            'webglcontextrestored',
            () => {
                this.contextLost = false;

                console.info(
                    '[Museum] WebGL context restored'
                );

                // Loading will restart the render loop itself.

                if (this.loading) {
                    this.status.textContent =
                        'Restoring museum...';

                    return;
                }

                if (!this.loaded || !this.loader.model) {
                    this.startButton.disabled = true;

                    this.status.textContent =
                        'WebGL restored. Reload the page.';

                    return;
                }

                this.renderer.renderLists.dispose();

                this.resetInputs();

                this.reticleLastUpdate = -Infinity;
                this.reticleModel = null;

                this.startButton.disabled = false;

                this.status.textContent =
                    'WebGL restored - Museum ready';

                this.startRendering();
            }
        );
    }

    isFileDrag(event) {
        return Array.from(
            event.dataTransfer?.types ?? []
        ).includes('Files');
    }

    showDropOverlay() {
        this.dropMessage.textContent = this.loading
            ? 'A museum is currently loading'
            : 'Drop museum files';

        this.dropOverlay.hidden = false;
    }

    hideDropOverlay() {
        this.dragDepth = 0;
        this.dropOverlay.hidden = true;
    }

    attachDropEvents() {
        window.addEventListener('dragenter', event => {
            if (!this.isFileDrag(event)) return;

            event.preventDefault();

            this.dragDepth++;

            this.showDropOverlay();
        });

        window.addEventListener('dragover', event => {
            if (!this.isFileDrag(event)) return;

            event.preventDefault();

            if (event.dataTransfer) {
                event.dataTransfer.dropEffect =
                    this.loading ? 'none' : 'copy';
            }

            this.showDropOverlay();
        });

        window.addEventListener('dragleave', event => {
            if (!this.isFileDrag(event)) return;

            this.dragDepth = Math.max(
                0,
                this.dragDepth - 1
            );

            if (this.dragDepth === 0) {
                this.hideDropOverlay();
            }
        });

        window.addEventListener('drop', async event => {
            event.preventDefault();

            // Read the FileList synchronously before any
            // asynchronous loading operation.

            const files = Array.from(
                event.dataTransfer?.files ?? []
            );

            this.hideDropOverlay();

            if (!files.length || this.loading) {
                return;
            }

            await this.loadMuseum(files);
        });

        window.addEventListener('dragend', () => {
            this.hideDropOverlay();
        });

        window.addEventListener('blur', () => {
            this.hideDropOverlay();
        });
    }

    resize() {
        if (!this.camera || this.contextLost) return;

        const width = Math.max(this.canvas.clientWidth, 1);
        const height = Math.max(this.canvas.clientHeight, 1);

        this.camera.aspect = width / height;
        this.camera.updateProjectionMatrix();

        this.renderer.setSize(width, height, false);
    }

    startRendering() {
        if (
            this.loading ||
            this.contextLost ||
            !this.loaded
        ) {
            return;
        }

        this.previousTime = null;

        this.renderer.setPixelRatio(
            Math.min(
                window.devicePixelRatio || 1,
                this.isMobile
                    ? MuseumPlayer.MOBILE_PIXEL_RATIO
                    : MuseumVisibility.MAX_PIXEL_RATIO
            )
        );

        this.resize();

        let frameCount = 0;
        let lastReportTime = null;

        this.renderer.setAnimationLoop((time) => {
            const delta = this.previousTime === null
                ? 0
                : Math.min(
                    (time - this.previousTime) / 1000,
                    0.05
                );

            this.previousTime = time;

            this.update(delta);

            this.loader.info.update(delta);

            if (this.trackedModel !== this.loader.model) {
                this.trackedModel = this.loader.model;

                this.visibility = this.trackedModel
                    ? new MuseumVisibility(this.trackedModel)
                    : null;
            }

            this.visibility?.update(
                this.camera,
                this.renderer
            );

            this.updateReticle(time);

            this.renderer.render(
                this.scene,
                this.camera
            );

            if (MuseumVisibility.DEBUG) {
                lastReportTime ??= time;

                frameCount++;

                const elapsed = time - lastReportTime;

                if (elapsed >= 1000) {
                    const info = this.renderer.info;

                    console.info('[Museum] Performance', {
                        fps: Math.round(
                            frameCount * 1000 / elapsed
                        ),

                        frameTimeMS: Number(
                            (elapsed / frameCount).toFixed(2)
                        ),

                        drawCalls: info.render.calls,
                        triangles: info.render.triangles,

                        geometries: info.memory.geometries,
                        textures: info.memory.textures,

                        shaderPrograms: info.programs?.length ?? 0,

                        pixelRatio: this.renderer.getPixelRatio(),

                        resolution:
                            `${this.canvas.width}x${this.canvas.height}`,

                        ...this.visibility?.getStats()
                    });

                    frameCount = 0;
                    lastReportTime = time;
                }
            }
        });
    }

    stopRendering() {
        this.renderer.setAnimationLoop(null);
        this.previousTime = null;
    }

    resetPosition() {
        const start = this.loader.start;

        const position =
            start?.position ??
            MuseumPlayer.SPAWN_POSITION;

        const yaw =
            start?.yaw ??
            MuseumPlayer.SPAWN_YAW;

        this.camera.position.fromArray(position);

        this.camera.position.y =
            MuseumPlayer.GROUND_LEVEL +
            MuseumPlayer.HEIGHT;

        this.camera.rotation.set(
            0,
            yaw,
            0,
            'YXZ'
        );

        this.camera.updateMatrixWorld(true);
    }

    resume() {
        if (
            !this.loaded ||
            this.loading ||
            this.contextLost
        ) {
            if (this.controls.isLocked) {
                this.controls.unlock();
            }

            return;
        }

        this.resetInputs();

        this.active = true;
        this.overlay.hidden = true;
        this.reticleLastUpdate = -Infinity;
        this.reticleModel = null;

        this.reticle.classList.remove('is-info');
        this.reticle.hidden = false;

        if (this.mobileControls) {
            this.mobileControls.hidden = false;
        }
    }

    pause() {

        this.active = false;

        this.reticle.hidden = true;
        this.reticle.classList.remove('is-info');
        this.reticleModel = null;
        this.loader.info.close(true);

        this.resetInputs();

        this.overlay.hidden = false;
        this.status.textContent = 'Paused';
        this.startButton.textContent = 'Resume';

        if (this.mobileControls) {
            this.mobileControls.hidden = true;
        }

        if (this.controls.isLocked) {
            this.controls.unlock();
        }
    }

    resetInputs() {
        this.keys.clear();

        this.direction.set(0, 0);
        this.joystickDirection.set(0, 0);

        const joystickPointerId = this.joystickPointerId;
        const lookPointerId = this.lookPointerId;

        this.joystickPointerId = null;
        this.lookPointerId = null;

        if (
            joystickPointerId !== null &&
            this.joystick?.hasPointerCapture(joystickPointerId)
        ) {
            this.joystick.releasePointerCapture(
                joystickPointerId
            );
        }

        if (
            lookPointerId !== null &&
            this.canvas.hasPointerCapture(lookPointerId)
        ) {
            this.canvas.releasePointerCapture(
                lookPointerId
            );
        }

        this.resetJoystick();
    }

    createMobileControls() {
        const style = document.createElement('style');

        style.textContent = `
            #scene {
                touch-action: none;
                overscroll-behavior: none;
                -webkit-user-select: none;
                user-select: none;
                -webkit-touch-callout: none;
            }

            #museum-mobile-controls {
                position: fixed;
                inset: 0;
                z-index: 20;
                pointer-events: none;
                user-select: none;
                -webkit-user-select: none;
                -webkit-touch-callout: none;
            }

            #museum-mobile-controls[hidden] {
                display: none;
            }

            #museum-joystick {
                position: absolute;
                left: max(
                    ${MuseumPlayer.JOYSTICK_MARGIN}px,
                    env(safe-area-inset-left)
                );
                bottom: max(
                    ${MuseumPlayer.JOYSTICK_MARGIN}px,
                    env(safe-area-inset-bottom)
                );

                width: ${MuseumPlayer.JOYSTICK_SIZE}px;
                height: ${MuseumPlayer.JOYSTICK_SIZE}px;

                box-sizing: border-box;
                border: 1px solid rgba(255, 255, 255, 0.4);
                border-radius: 50%;

                background: rgba(255, 255, 255, 0.12);
                opacity: ${MuseumPlayer.JOYSTICK_OPACITY};

                touch-action: none;
                pointer-events: auto;

                transition: background 120ms ease;
            }

            #museum-joystick.active {
                background: rgba(255, 255, 255, 0.22);
                opacity: 1;
            }

            #museum-joystick-knob {
                position: absolute;
                top: 50%;
                left: 50%;

                width: ${MuseumPlayer.JOYSTICK_KNOB_SIZE}px;
                height: ${MuseumPlayer.JOYSTICK_KNOB_SIZE}px;

                box-sizing: border-box;
                border: 1px solid rgba(255, 255, 255, 0.6);
                border-radius: 50%;

                background: rgba(255, 255, 255, 0.45);

                transform: translate(-50%, -50%);
                pointer-events: none;
            }

            #museum-pause {
                position: absolute;

                top: max(16px, env(safe-area-inset-top));
                right: max(16px, env(safe-area-inset-right));

                width: 44px;
                height: 44px;

                display: flex;
                align-items: center;
                justify-content: center;
                gap: 5px;

                padding: 0;
                border: 1px solid rgba(255, 255, 255, 0.4);
                border-radius: 8px;

                background: rgba(0, 0, 0, 0.35);

                pointer-events: auto;
                touch-action: manipulation;
                cursor: pointer;
            }

            #museum-pause span {
                display: block;
                width: 4px;
                height: 16px;
                border-radius: 1px;
                background: #fff;
                pointer-events: none;
            }

            @media (max-height: 400px) {
                #museum-joystick {
                    width: 110px;
                    height: 110px;
                }

                #museum-joystick-knob {
                    width: 44px;
                    height: 44px;
                }
            }
        `;

        document.head.appendChild(style);

        this.mobileControls = document.createElement('div');
        this.mobileControls.id = 'museum-mobile-controls';
        this.mobileControls.hidden = true;

        this.joystick = document.createElement('div');
        this.joystick.id = 'museum-joystick';
        this.joystick.setAttribute('aria-label', 'Movement joystick');

        this.joystickKnob = document.createElement('div');
        this.joystickKnob.id = 'museum-joystick-knob';

        this.joystick.appendChild(this.joystickKnob);

        this.pauseButton = document.createElement('button');
        this.pauseButton.id = 'museum-pause';
        this.pauseButton.type = 'button';
        this.pauseButton.setAttribute('aria-label', 'Pause');

        this.pauseButton.appendChild(
            document.createElement('span')
        );

        this.pauseButton.appendChild(
            document.createElement('span')
        );

        this.mobileControls.appendChild(this.joystick);
        this.mobileControls.appendChild(this.pauseButton);

        document.body.appendChild(this.mobileControls);

        const instructions = this.overlay.querySelector('p:last-child');

        if (instructions) {
            instructions.textContent =
                'Use the joystick to move - Drag the screen to look around';
        }

        this.attachMobileEvents();
    }

    attachMobileEvents() {
        this.joystick.addEventListener('pointerdown', (event) => {
            if (!this.active) return;
            if (this.joystickPointerId !== null) return;

            event.preventDefault();
            event.stopPropagation();

            this.joystickPointerId = event.pointerId;

            this.joystick.setPointerCapture(event.pointerId);
            this.joystick.classList.add('active');

            this.updateJoystick(
                event.clientX,
                event.clientY
            );
        });

        this.joystick.addEventListener('pointermove', (event) => {
            if (event.pointerId !== this.joystickPointerId) {
                return;
            }

            event.preventDefault();

            this.updateJoystick(
                event.clientX,
                event.clientY
            );
        });

        const releaseJoystick = (event) => {
            if (event.pointerId !== this.joystickPointerId) {
                return;
            }

            this.joystickPointerId = null;

            this.resetJoystick();
        };

        this.joystick.addEventListener(
            'pointerup',
            releaseJoystick
        );

        this.joystick.addEventListener(
            'pointercancel',
            releaseJoystick
        );

        this.joystick.addEventListener(
            'lostpointercapture',
            releaseJoystick
        );

        this.canvas.addEventListener('pointerdown', (event) => {
            if (!this.active) return;
            if (this.lookPointerId !== null) return;

            if (
                event.pointerType !== 'touch' &&
                event.pointerType !== 'pen'
            ) {
                return;
            }

            event.preventDefault();

            this.lookPointerId = event.pointerId;
            this.lookTravel = 0;

            this.lookX = event.clientX;
            this.lookY = event.clientY;

            this.canvas.setPointerCapture(event.pointerId);
        });

        this.canvas.addEventListener('pointermove', (event) => {
            if (event.pointerId !== this.lookPointerId) {
                return;
            }

            event.preventDefault();

            const deltaX = event.clientX - this.lookX;

            const deltaY = event.clientY - this.lookY;

            this.lookTravel += Math.hypot(
                deltaX,
                deltaY
            );

            this.lookX = event.clientX;
            this.lookY = event.clientY;

            this.updateTouchLook(deltaX, deltaY);
        });


        const releaseLook = event => {
            if (event.pointerId !== this.lookPointerId) {
                return;
            }

            const distance = Math.hypot(
                event.clientX - this.lookX,
                event.clientY - this.lookY
            );

            const tap =
                event.type === 'pointerup' &&
                this.active &&
                this.lookTravel + distance <= 8;

            this.lookPointerId = null;
            this.lookTravel = 0;

            if (tap) {
                this.interact();
            }
        };

        this.canvas.addEventListener(
            'pointerup',
            releaseLook
        );

        this.canvas.addEventListener(
            'pointercancel',
            releaseLook
        );

        this.canvas.addEventListener(
            'lostpointercapture',
            releaseLook
        );

        this.pauseButton.addEventListener('click', () => {
            this.pause();
        });

        this.canvas.addEventListener('contextmenu', (event) => {
            event.preventDefault();
        });

        this.joystick.addEventListener('contextmenu', (event) => {
            event.preventDefault();
        });
    }

    updateJoystick(clientX, clientY) {
        const bounds = this.joystick.getBoundingClientRect();
        const knobBounds = this.joystickKnob.getBoundingClientRect();

        const centerX = bounds.left + bounds.width * 0.5;
        const centerY = bounds.top + bounds.height * 0.5;

        const radius = Math.max(
            (bounds.width - knobBounds.width) * 0.5,
            1
        );

        let x = (clientX - centerX) / radius;
        let y = (clientY - centerY) / radius;

        const length = Math.sqrt(x * x + y * y);

        if (length > 1) {
            x /= length;
            y /= length;
        }

        this.joystickKnob.style.transform = `
            translate(-50%, -50%)
            translate(${x * radius}px, ${y * radius}px)
        `;

        const magnitude = Math.min(length, 1);
        const deadZone = MuseumPlayer.JOYSTICK_DEAD_ZONE;

        if (magnitude <= deadZone) {
            this.joystickDirection.set(0, 0);

            return;
        }

        const strength =
            (magnitude - deadZone) / (1 - deadZone);

        this.joystickDirection
            .set(x, -y)
            .normalize()
            .multiplyScalar(strength);
    }

    resetJoystick() {
        this.joystickDirection.set(0, 0);

        if (this.joystick) {
            this.joystick.classList.remove('active');
        }

        if (this.joystickKnob) {
            this.joystickKnob.style.transform =
                'translate(-50%, -50%)';
        }
    }

    updateTouchLook(deltaX, deltaY) {
        this.lookRotation.setFromQuaternion(
            this.camera.quaternion,
            'YXZ'
        );

        this.lookRotation.y -=
            deltaX * MuseumPlayer.TOUCH_SENSITIVITY;

        this.lookRotation.x -=
            deltaY * MuseumPlayer.TOUCH_SENSITIVITY;

        this.lookRotation.x = THREE.MathUtils.clamp(
            this.lookRotation.x,
            -Math.PI / 2 + 0.01,
            Math.PI / 2 - 0.01
        );

        this.lookRotation.z = 0;

        this.camera.quaternion.setFromEuler(
            this.lookRotation
        );

        this.camera.updateMatrixWorld(true);
    }


    updateReticle(time) {
        if (!this.active || !this.loader.model) {
            return;
        }

        const interval =
            MuseumPlayer.RETICLE_UPDATE_INTERVAL;

        if (time - this.reticleLastUpdate < interval) {
            return;
        }

        this.camera.updateWorldMatrix(true, false);

        const model = this.loader.model;

        const changed =
            model !== this.reticleModel ||
            !this.reticleMatrix.equals(
                this.camera.matrixWorld
            );

        if (!changed) return;

        this.reticleLastUpdate = time;
        this.reticleModel = model;

        this.reticleMatrix.copy(
            this.camera.matrixWorld
        );

        const hit = this.loader.info.pick(this.camera);

        const interactive = Boolean(
            hit &&
            this.loader.templateTexture &&
            this.loader.info.validateRegion(hit.marker.atlas)
        );

        this.reticle.classList.toggle(
            'is-info',
            interactive
        );
    }

    interact() {
        if (!this.loaded || !this.active) return;

        this.loader.info.interact(this.camera);
    }

    attachEvents() {
        this.canvas.addEventListener('click', event => {
            if (
                this.isMobile ||
                !this.active ||
                !this.controls.isLocked ||
                event.button !== 0
            ) {
                return;
            }

            this.interact();
        });

        this.startButton.addEventListener('click', () => {
            if (
                !this.loaded ||
                this.loading ||
                this.contextLost
            ) {
                return;
            }

            if (this.isMobile) {
                this.resume();
            } else {
                this.controls.lock();
            }
        });

        this.controls.addEventListener('lock', () => {
            this.resume();
        });

        this.controls.addEventListener('unlock', () => {
            if (this.active && !this.loading) {
                this.pause();
            }
        });

        window.addEventListener('keydown', (event) => {
            if (!this.active) return;

            const key = event.key.toLowerCase();

            if (this.isMobile && key === 'escape') {
                this.pause();

                return;
            }

            this.keys.add(key);

            if (this.isMovementKey(key)) {
                event.preventDefault();
            }
        });

        window.addEventListener('keyup', (event) => {
            this.keys.delete(event.key.toLowerCase());
        });

        window.addEventListener('blur', () => {
            this.resetInputs();
        });

        window.addEventListener('resize', () => {
            this.resetInputs();
        });

        document.addEventListener('visibilitychange', () => {
            if (document.hidden && this.active) {
                this.pause();
            }
        });

        document.addEventListener('pointerlockerror', () => {
            if (this.isMobile || this.loading) return;

            this.pause();
            this.status.textContent = 'Unable to capture mouse';
        });
    }

    isMovementKey(key) {
        return [
            'z',
            'q',
            's',
            'd',
            'w',
            'a',
            'arrowup',
            'arrowdown',
            'arrowleft',
            'arrowright',
            'shift'
        ].includes(key);
    }

    isPressed(...keys) {
        return keys.some((key) => this.keys.has(key));
    }

    updateDesktopDirection() {
        const forward = Number(
            this.isPressed('z', 'w', 'arrowup')
        );

        const backward = Number(
            this.isPressed('s', 'arrowdown')
        );

        const left = Number(
            this.isPressed('q', 'a', 'arrowleft')
        );

        const right = Number(
            this.isPressed('d', 'arrowright')
        );

        this.direction.set(
            right - left,
            forward - backward
        );

        if (this.direction.lengthSq() > 1) {
            this.direction.normalize();
        }
    }

    updateMobileDirection() {
        this.direction.copy(
            this.joystickDirection
        );
    }

    update(delta) {
        if (!this.loaded || !this.active) {
            return;
        }

        if (!this.isMobile && !this.controls.isLocked) {
            return;
        }

        let speed = MuseumPlayer.SPEED;

        if (this.isMobile) {
            this.updateMobileDirection();

            speed *= MuseumPlayer.MOBILE_SPEED_MULTIPLIER;
        } else {
            this.updateDesktopDirection();

            if (this.isPressed('shift')) {
                speed *= MuseumPlayer.SPRINT_MULTIPLIER;
            }
        }

        const distance = speed * delta;

        this.camera.updateMatrixWorld(true);

        this.controls.moveRight(
            this.direction.x * distance
        );

        this.controls.moveForward(
            this.direction.y * distance
        );

        this.camera.position.y =
            MuseumPlayer.GROUND_LEVEL + MuseumPlayer.HEIGHT;
    }
}

new MuseumPlayer().start();
