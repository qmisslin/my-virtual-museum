export class MuseumLocalFiles {
    constructor(files, museum) {
        this.files = files;
        this.museum = museum;

        this.urls = new Map();
    }

    static async readMetadata(file) {
        if (file.size < 20) {
            throw new Error('Invalid GLB header');
        }

        const header = await file
            .slice(0, 20)
            .arrayBuffer();

        const view = new DataView(header);

        const magic = view.getUint32(0, true);
        const version = view.getUint32(4, true);
        const totalLength = view.getUint32(8, true);
        const jsonLength = view.getUint32(12, true);
        const chunkType = view.getUint32(16, true);

        if (magic !== 0x46546c67) {
            throw new Error('Invalid GLB signature');
        }

        if (version !== 2) {
            throw new Error('Unsupported GLB version');
        }

        if (
            totalLength !== file.size ||
            jsonLength === 0 ||
            jsonLength % 4 !== 0 ||
            20 + jsonLength > totalLength
        ) {
            throw new Error('Invalid GLB length');
        }

        if (chunkType !== 0x4e4f534a) {
            throw new Error('Missing GLB JSON chunk');
        }

        return JSON.parse(
            await file
                .slice(20, 20 + jsonLength)
                .text()
        );
    }

    static getManifest(json) {
        const entries = [
            ...(json.nodes ?? []),
            ...(json.scenes ?? [])
        ];

        for (const entry of entries) {
            const manifest = entry.extras?.museum;

            if (
                manifest?.format === 'my-virtual-museum' &&
                Array.isArray(manifest.instances)
            ) {
                return manifest;
            }
        }

        return null;
    }

    static async create(input) {
        const files = new Map();
        const museums = [];
        const filenames = new Set();

        for (const file of input) {
            if (!/\.(glb|svg)$/i.test(file.name)) {
                continue;
            }

            if (filenames.has(file.name)) {
                throw new Error(
                    'Duplicate filename: ' + file.name
                );
            }

            filenames.add(file.name);

            if (/\.svg$/i.test(file.name)) {
                files.set(file.name, file);
                continue;
            }

            try {
                const json = await this.readMetadata(file);

                const manifest = this.getManifest(json);

                files.set(file.name, file);

                if (manifest) {
                    museums.push({
                        file,
                        manifest
                    });
                }
            } catch (error) {
                console.warn(
                    '[Museum] Invalid local GLB:',
                    file.name,
                    error
                );
            }
        }

        if (!museums.length) {
            throw new Error(
                'No museum GLB found in the dropped files'
            );
        }

        if (museums.length > 1) {
            throw new Error(
                'Drop only one museum GLB at a time'
            );
        }

        const { file, manifest } = museums[0];

        const templateFilename =
            manifest.templateAtlas?.filename ??
            'template.svg';

        if (!files.has(templateFilename)) {
            const svgs = [...files.values()].filter(
                entry => /\.svg$/i.test(entry.name)
            );

            // Accept a uniquely supplied SVG even if the
            // browser has renamed the downloaded file.

            if (svgs.length === 1) {
                files.set(
                    templateFilename,
                    svgs[0]
                );

                console.info(
                    '[Museum] Local SVG mapped to atlas:',
                    svgs[0].name,
                    templateFilename
                );
            }
        }

        console.info('[Museum] Local files identified', {
            museum: file.name,
            files: [...filenames]
        });

        return new this(files, file);
    }

    getUrl(filename) {
        const file = this.files.get(filename);

        if (!file) {
            throw new Error(
                'Local asset not supplied: ' + filename
            );
        }

        // Reuse object URLs when a file is referenced
        // by multiple artwork instances.

        if (!this.urls.has(file)) {
            this.urls.set(
                file,
                URL.createObjectURL(file)
            );
        }

        return this.urls.get(file);
    }

    dispose() {
        for (const url of this.urls.values()) {
            URL.revokeObjectURL(url);
        }

        this.urls.clear();
        this.files.clear();
        this.museum = null;
    }
}
