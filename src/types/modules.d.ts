declare module '*.md' {
    const text:string
    export default text
}

declare module 'js-yaml' {
    export interface DumpOptions {
        lineWidth?:number;
        noRefs?:boolean;
        sortKeys?:boolean;
    }
    export function safeLoad (text:string):unknown
    export function safeDump (value:unknown, opts?:DumpOptions):string
    export function load (text:string):unknown
    export function dump (value:unknown, opts?:DumpOptions):string
    const yaml:{
        safeLoad:typeof safeLoad;
        safeDump:typeof safeDump;
        load:typeof load;
        dump:typeof dump;
    }
    export default yaml
}
