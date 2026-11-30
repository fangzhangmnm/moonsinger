export interface SoundEntry {
    id: string;
    kind: string;
    name: string;
    description?: string;
    file: string;
    format: string;
    bytes: number;
    sha256: string;
    license: {
        name: string;
        summary?: string;
        file?: string;
        bytes?: number;
        sha256?: string;
    };
    attribution: string;
    homepage?: string;
    source?: string;
    date?: string;
    notes?: string;
}
/** 出厂的家族镜像，按顺序试：腾讯云 EdgeOne → GitHub Pages（user 2026-11-28「tencent > github > hf」；HF 没建）。 */
export declare const SOUNDS_MIRRORS: readonly ["https://sounds.weebpaint.com", "https://fangzhangmnm.github.io/pwa-sounds"];
/** 出厂预填的音源库地址（设置里能改；先找同源 pwa-sounds/，设置里的之后再试 SOUNDS_MIRRORS）。 */
export declare const SOUNDS_SOURCE_DEFAULT: string;
export declare const SOUNDS: Record<string, SoundEntry>;
