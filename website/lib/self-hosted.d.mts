export declare const SELF_HOSTED: boolean;
export declare function isSelfHosted(): boolean;
export declare const ABOUT_SERVER_PATH: "/about-server";
export type SelfHostedRoute = { kind: "redirect"; to: string } | { kind: "missing" };
export declare function selfHostedRouteFor(pathname: string, selfHosted?: boolean): SelfHostedRoute | null;
export declare const SELF_HOSTED_OPS_HOME: "/ops/reports";
