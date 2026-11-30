export class MarkerDialog {
    constructor(editor) {
        this.editor = editor;

        this.dialog = document.getElementById('marker-dialog');
        this.form = document.getElementById('marker-form');
        this.title = document.getElementById('marker-title');
        this.name = document.getElementById('marker-name');
        this.description = document.getElementById('marker-description');
        this.infoFields = document.getElementById('marker-info-fields');
        this.file = document.getElementById('artwork-file');
        this.filename = document.getElementById('artwork-filename');
        this.error = document.getElementById('marker-error');
        this.removeButton = document.getElementById('remove-artwork');

        this.marker = null;
        this.removeRequested = false;
        this.busy = false;

        document.getElementById('load-artwork').addEventListener(
            'click',
            () => this.file.click()
        );

        this.file.addEventListener('change', () => {
            const file = this.file.files?.[0];

            if (!file) return;

            this.removeRequested = false;
            this.filename.textContent = file.name;
            this.removeButton.hidden = false;
        });

        this.removeButton.addEventListener('click', () => {
            this.removeRequested = true;
            this.file.value = '';
            this.filename.textContent = 'No artwork';
            this.removeButton.hidden = true;
        });

        document.getElementById('cancel-marker').addEventListener(
            'click',
            () => {
                if (!this.busy) this.dialog.close();
            }
        );

        this.dialog.addEventListener('cancel', event => {
            if (this.busy) event.preventDefault();
        });

        this.form.addEventListener('submit', event => {
            event.preventDefault();
            this.save();
        });
    }

    open(marker) {
        if (this.dialog.open || this.busy) return;

        this.marker = marker;
        this.removeRequested = false;
        this.file.value = '';
        this.error.textContent = '';

        this.title.textContent = marker.type === 'template'
            ? 'Edit template'
            : 'Edit info';

        this.name.value = marker.name;
        this.description.value = marker.description;

        this.infoFields.hidden = marker.type !== 'info';

        const artwork = this.editor.artworks.serialize(marker);

        this.filename.textContent = artwork?.filename ?? 'No artwork';
        this.removeButton.hidden = !artwork;

        this.editor.pointerDown = null;
        this.editor.selection.hover(null);

        this.dialog.showModal();
        this.name.focus();
        this.name.select();
    }

    async save() {
        if (!this.marker || this.busy) return;

        const marker = this.marker;
        const name = this.name.value.trim();

        this.error.textContent = '';

        if (!name) {
            this.error.textContent = 'Name cannot be empty';
            return;
        }

        if (!this.editor.markers.isNameAvailable(name, marker)) {
            this.error.textContent = 'Name already exists';
            return;
        }

        this.busy = true;

        const controls = this.form.querySelectorAll(
            'button, input, textarea'
        );

        for (const control of controls) {
            control.disabled = true;
        }

        try {
            if (marker.type === 'info') {
                const file = this.file.files?.[0];

                if (this.removeRequested) {
                    this.editor.artworks.remove(marker);
                } else if (file) {
                    await this.editor.artworks.load(marker, file);
                }
            }

            this.editor.markers.rename(
                marker,
                name,
                marker.type === 'info' ? this.description.value : ''
            );

            const artwork = this.editor.artworks.objects.get(marker.id);

            if (artwork) {
                artwork.name = name;
            }

            this.dialog.close();
        } catch (error) {
            this.error.textContent = error.message;
            console.error(error);
        } finally {
            this.busy = false;

            for (const control of controls) {
                control.disabled = false;
            }
        }
    }
}
