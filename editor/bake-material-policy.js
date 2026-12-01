export class BakeMaterialPolicy {
    static SUFFIX_PATTERN =
        /(?:\.(?:no-ao|no-shadow))+(?:\.\d+)?$/i;

    static getSuffixes(material) {
        const name = (material?.name ?? '').trim().toLowerCase();

        const suffixes = name.match(this.SUFFIX_PATTERN);

        return new Set(
            suffixes?.[0].split('.').filter(Boolean) ?? []
        );
    }

    static usesAO(material) {
        return !this.getSuffixes(material).has('no-ao');
    }

    static usesShadows(material) {
        return !this.getSuffixes(material).has('no-shadow');
    }
}
