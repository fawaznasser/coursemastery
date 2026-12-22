module.exports.user = function (event) {
    const claims = event?.requestContext?.authorizer?.claims;
    if (claims && typeof claims === "object" && typeof claims.sub === "string" && claims.sub) {
        return claims;
    }
    throw "Unauthorized";
};

module.exports.admin = function (u) {
    // API Gateway sends the groups as text ("admin" or "admin,staff"), so match
    // the whole name: a group called "nonadmin" must not count.
    const groups = Array.isArray(u["cognito:groups"])
        ? u["cognito:groups"]
        : String(u["cognito:groups"] || "").replace(/[[\]]/g, "").split(/[\s,]+/);
    if (!groups.includes("admin")) {
        throw "Forbidden";
    }
};
