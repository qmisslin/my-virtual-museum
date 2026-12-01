import { Assets } from './assets.js';
import { MuseumScene } from './scene.js';
import { MuseumIO } from './io.js';
import { EditorLibrary } from './library.js';

export class MuseumApp {
    constructor() {
        this.assets = new Assets();
        this.editor = null;
        this.io = null;
        this.library = null;
        this.busy = false;

        this.status = document.getElementById('status');
        this.fileInput = document.getElementById('file-input');
    }

    async start() {
        try {
            this.setStatus('Loading assets...');

            await this.assets.load();

            this.editor = new MuseumScene(
                document.getElementById('scene'),
                this.assets
            );

            this.io = new MuseumIO(
                this.editor,
                this.assets,
                message => this.setStatus(message)
            );

            this.editor.artworks.runOperation =
                operation => this.runOperation(operation);

            this.library = new EditorLibrary(this.editor, this.assets);

            this.bindUI();
            this.setStatus('');
        } catch (error) {
            this.setStatus('Error: ' + error.message);
            console.error(error);
        }
    }

    setStatus(message) {
        this.status.textContent = message;
    }

    bindUI() {
        document.getElementById('import-glb').addEventListener('click', () => {
            this.fileInput.click();
        });

        this.fileInput.addEventListener('change', async () => {
            const files = Array.from(
                this.fileInput.files ?? []
            );

            this.fileInput.value = '';

            if (!files.length) return;

            await this.runOperation(
                () => this.io.importFiles(files)
            );
        });

        document.getElementById('export-glb').addEventListener('click', () => {
            this.runOperation(() => this.io.exportGLB());
        });

        document.getElementById('export-template').addEventListener('click', () => {
            this.runOperation(() => this.io.exportTemplate());
        });

        document.getElementById('clear').addEventListener('click', () => {
            this.editor.clear();
            this.setStatus('Scene cleared');
        });

        window.addEventListener('keydown', event => {
            if (this.busy || event.repeat) return;

            if (
                event.target instanceof HTMLInputElement ||
                event.target instanceof HTMLTextAreaElement ||
                event.target?.isContentEditable
            ) {
                return;
            }

            if (
                (event.key === 'Delete' || event.key === 'Backspace') &&
                this.editor.selected
            ) {
                event.preventDefault();
                this.editor.removeSelection();
            }
        });
    }

    async runOperation(operation) {
        if (this.busy) return;

        this.busy = true;

        const root = document.getElementById('editor');
        const buttons = document.querySelectorAll('#toolbar button');

        this.editor.stopPlacement();
        this.editor.pointerDown = null;

        root.classList.add('busy');

        for (const button of buttons) {
            button.disabled = true;
        }

        try {
            await operation();
        } catch (error) {
            this.setStatus('Error: ' + error.message);
            console.error(error);
        } finally {
            root.classList.remove('busy');

            for (const button of buttons) {
                button.disabled = false;
            }

            this.busy = false;
        }
    }
}

new MuseumApp().start();
