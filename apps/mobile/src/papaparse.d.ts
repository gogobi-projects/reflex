declare module 'papaparse' {
  export interface ParseConfig<T = string[]> {
    delimiter?: string;
    skipEmptyLines?: boolean | 'greedy';
    header?: boolean;
    quotes?: boolean | boolean[];
    quoteChar?: string;
    escapeChar?: string;
    dynamicTyping?: boolean;
    fastMode?: boolean;
  }

  export interface ParseError {
    type: string;
    code: string;
    message: string;
    row?: number;
  }

  export interface ParseResult<T = string[]> {
    data: T[];
    errors: ParseError[];
    meta: {
      delimiter: string;
      linebreak: string;
      aborted: boolean;
      truncated: boolean;
      cursor: number;
    };
  }

  const Papa: {
    parse<T = string[]>(input: string, config?: ParseConfig<T>): ParseResult<T>;
  };

  export default Papa;
}
