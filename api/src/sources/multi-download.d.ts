export declare const BLOCK_BYTES: number;
export declare const PART_BYTES: number;
/** 没下完的块存在哪（设备上；key = 文件的 sha256）。 */
export interface PartialStore {
    load(key: string, blocks: number): Promise<Map<number, Uint8Array>>;
    save(key: string, i: number, b: Uint8Array): Promise<void>;
    clear(key: string): Promise<void>;
}
export interface MultiOpts {
    bases: string[];
    file: string;
    bytes: number;
    key: string;
    onProgress(done: number): void;
    /** 现在在用哪几个地址、各自多快，以及最近一件事（叫了谁来帮、换掉了谁）。 */
    onStatus?(line: string): void;
    partial?: PartialStore;
    /** 一个地址这么久一个字节都没来 = 这次不用它。 */ stallMs: number;
    /** 一个地址上来之后过多久估一次要不要再叫一个。 */ hedgeMs?: number;
    /** 估计还要超过这么久 = 叫下一个地址来帮。 */ slowMs?: number;
    maxActive?: number;
    blockBytes?: number;
    tickMs?: number;
}
export declare function downloadMulti(o: MultiOpts): Promise<Uint8Array>;
