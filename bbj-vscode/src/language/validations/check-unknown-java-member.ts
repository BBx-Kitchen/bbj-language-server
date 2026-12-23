import { AstUtils, isAstNode, ValidationAcceptor, ValidationChecks, ValidationRegistry } from 'langium';
import type { BBjServices } from '../bbj-module.js';
import { TypeInferer } from '../bbj-type-inferer.js';
import {
    Assignment,
    BBjAstType,
    Expression,
    JavaClass,
    MemberCall,
    NamedElement,
    isArrayDecl,
    isAssignment,
    isBbjClass,
    isCastExpression,
    isConstructorCall,
    isJavaClass,
    isMethodCall,
    isStringLiteral,
    isSymbolRef,
    isVariableDecl
} from '../generated/ast.js';

import { isTemplateStringArray } from '../bbj-scope-local.js';
import { canUseProtectedMembers, javaSuperclassOf } from '../java-protected-access.js';
import type { JavaInteropService } from '../java-interop.js';

/** Diagnostic code carried by every Error this check emits. */
export const UNKNOWN_JAVA_MEMBER_CODE = 'bbj-unknown-java-member';

/**
 * True only for a Java class the interop backend actually described. `createStubClass` sets
 * `error` on every stub returned for a failed, cancelled, cold or depth-limited resolution, so
 * only a class the backend fully resolved passes here. The synthetic BBjAPI fallback
 * (`lib/bbj-api.ts`) parses to a BbjClass, never a JavaClass, so it never reaches this guard.
 */
export function isFullyResolvedJavaClass(type: unknown): type is JavaClass {
    return isJavaClass(type) && !type.error;
}

/**
 * True when the resolved receiver type is exactly `java.lang.Object` -- the universal supertype a
 * BBj variable, field or parameter declared as `Object` can legitimately hold ANY runtime value,
 * including an array (Java's own array-to-Object covariance). An array's own pseudo-members (for
 * example `.length`) are never in Object's own member list, so no member call reached through a
 * bare Object-declared receiver is ever certain enough to be reported as missing -- found via the
 * live-backend corpus review, where a method parameter declared `Object` received an array.
 */
export function isUniversalObjectReceiver(type: unknown): boolean {
    return isJavaClass(type) && type.name === 'Object' && type.packageName === 'java.lang';
}

/**
 * Read `receiver.symbol.ref` for a SymbolRef, tolerating a cyclic-reference throw. Typed as
 * `unknown` rather than `NamedElement | undefined` (its true static type) because Assignment --
 * one of the shapes callers narrow this to with `isAssignment` -- is a plain AstNode, not a
 * NamedElement; narrowing a `NamedElement` typed value to it collapses to `never`, exactly the
 * same "let x;" widening bbj-type-inferer.ts already relies on for the identical read.
 */
function resolveSymbol(receiver: Expression): unknown {
    if (!isSymbolRef(receiver)) {
        return undefined;
    }
    try {
        return receiver.symbol?.ref;
    } catch {
        // Langium throws on cyclic reference resolution.
        return undefined;
    }
}

/**
 * True when `assignment`'s own variable is ALSO the target of another assignment anywhere in the
 * same file constructing a genuinely different class -- BBj allows a variable to be freely
 * reassigned to any type, and every reference resolves its receiver type back to the variable's
 * single declaring occurrence (its first assignment), so a real reassignment to a different class
 * makes that first assignment's own certainty just as unreliable as an untyped variable. Found via
 * the live-backend corpus review: a variable first constructed as one class, then reconstructed as
 * a completely different one a few lines later, misreporting every member the SECOND class
 * actually has as unknown on the FIRST.
 */
function isReassignedToADifferentConstructedClass(assignment: Assignment): boolean {
    if (!isConstructorCall(assignment.value) || !isSymbolRef(assignment.variable)) {
        return false;
    }
    const name = assignment.variable.symbol?.$refText?.toLowerCase();
    const ownClass = assignment.value.klass.$cstNode?.text?.trim().toLowerCase();
    if (!name || !ownClass) {
        return false;
    }
    const root = AstUtils.getDocument(assignment).parseResult.value;
    for (const node of AstUtils.streamAllContents(root)) {
        if (!isAssignment(node) || node === assignment || !isConstructorCall(node.value) || !isSymbolRef(node.variable)) {
            continue;
        }
        if (node.variable.symbol?.$refText?.toLowerCase() !== name) {
            continue;
        }
        const otherClass = node.value.klass.$cstNode?.text?.trim().toLowerCase();
        if (otherClass && otherClass !== ownClass) {
            return true;
        }
    }
    return false;
}

/**
 * True when the receiver's type is certain enough to trust an "unknown member" verdict on. BBj
 * dispatches an object method call on the runtime object, so a type reached only through a
 * method's return type or a Java field's type is a lower bound, not a guarantee -- such a
 * receiver keeps today's Warning instead of a new Error.
 */
export function hasCertainReceiverType(receiver: Expression, depth = 0): boolean {
    if (depth > 8) {
        return false;
    }
    if (isConstructorCall(receiver) || isCastExpression(receiver)) {
        return true;
    }
    if (isStringLiteral(receiver)) {
        // An empty string is a common BBj "not yet assigned" sentinel for an auto-declared
        // variable's first assignment; since every later reference's receiver type traces back to
        // that same declaring assignment (not whatever the variable was reassigned to since), an
        // empty-string first assignment is not certain enough to trust -- a non-empty string
        // literal is still trusted, since that shape has no such placeholder idiom.
        return receiver.value !== '';
    }
    if (isMethodCall(receiver)) {
        const method = receiver.method;
        if (isSymbolRef(method) && method.symbol?.$refText?.toLowerCase() === 'bbjapi') {
            // The linker's own getCandidate special-cases every `bbjapi(...)` method-call name
            // (case-insensitively) to resolve to the interop JavaClass BBjAPI when Java interop is
            // reachable, or otherwise to the synthetic stub declared in lib/bbj-api.ts, which is
            // always loaded under the fixed virtual document bbjlib:///bbj-api.bbl -- never to a
            // user-declared symbol, even one also named "bbjapi". Confirm the resolved element is
            // really one of those two built-ins rather than trusting the reference text alone.
            const resolved = resolveSymbol(method);
            if (isJavaClass(resolved)) {
                return true;
            }
            if (!isAstNode(resolved)) {
                return false;
            }
            try {
                return AstUtils.getDocument(resolved).uri.toString() === 'bbjlib:///bbj-api.bbl';
            } catch {
                // Detached/synthetic node with no owning document -- not the real built-in.
                return false;
            }
        }
        return false;
    }
    if (isSymbolRef(receiver)) {
        const ref = resolveSymbol(receiver);
        if (isJavaClass(ref)) {
            // Class reference, e.g. `String` after `USE java.lang.String`.
            return true;
        }
        if (isVariableDecl(ref) && !isArrayDecl(ref) && ref.arrayDims.length === 0) {
            // DECLARE, a typed field or a typed parameter -- but not an array of that type.
            // `declare Type[] var!` (or `Type@[] var!`) parses as a plain VariableDecl/FieldDecl/
            // ParameterDecl with non-empty arrayDims, not the separate ArrayDecl node the isArrayDecl
            // guard above already excludes -- an array's own pseudo-members (Java's `.length`) are
            // not members of the element class itself, so this receiver is not certain either.
            return true;
        }
        if (isAssignment(ref)) {
            // An undeclared variable takes its first assignment's own certainty -- unless the
            // same variable is reconstructed elsewhere as a different class, in which case this
            // first assignment is no more reliable than an untyped variable.
            if (isReassignedToADifferentConstructedClass(ref)) {
                return false;
            }
            return hasCertainReceiverType(ref.value, depth + 1);
        }
        return false;
    }
    return false;
}

/** Reports `memberCall` when its member is a protected one of `javaClass`; true when it did. */
function reportProtectedMember(memberCall: MemberCall, memberText: string, javaClass: JavaClass, accept: ValidationAcceptor): boolean {
    const isMatch = (m: { name: string, isProtected?: boolean }) =>
        m.isProtected === true && m.name.toLowerCase() === memberText.toLowerCase();
    const isMethod = javaClass.methods.some(isMatch);
    if (!isMethod && !javaClass.fields.some(isMatch)) {
        return false;
    }
    accept('error', `${isMethod ? 'Method' : 'Field'} '${memberText}' is protected in ${javaClass.name}: only a BBj class that extends it can use it`, {
        node: memberCall,
        property: 'member',
        data: { code: UNKNOWN_JAVA_MEMBER_CODE }
    });
    return true;
}

/**
 * Reports a method call or field read that does not exist on a fully resolved Java class as an
 * Error the diagnostic hierarchy cannot hide -- every uncertain receiver keeps today's linking
 * Warning. See the guards below; each returns silently, matching the codebase's own
 * silent-skip-on-ambiguous-input idiom (never throw, never flag an uncertain shape).
 */
export function checkUnknownJavaMember(memberCall: MemberCall, accept: ValidationAcceptor, typeInferer: TypeInferer,
    javaInterop?: JavaInteropService): void {
    if (!memberCall.member) {
        // Broken syntax like "obj!.   "
        return;
    }
    const memberText = memberCall.member.$refText;
    if (memberText.toLowerCase() === 'class') {
        // The implicit .class pseudo-member always resolves to java.lang.Class, regardless of
        // casing or whether java.lang.Class itself is resolvable in this environment.
        return;
    }
    const receiver = memberCall.receiver;
    const receiverSymbol = resolveSymbol(receiver);
    if (isArrayDecl(receiverSymbol) && isTemplateStringArray(receiverSymbol)) {
        // Template string field access (e.g. `key.my_col` from `DIM key$:"MY_COL:K(10)"`) --
        // the linker already skips linking this shape entirely.
        return;
    }
    let memberRef: NamedElement | undefined;
    try {
        memberRef = memberCall.member.ref;
    } catch {
        // Cyclic reference -- treat exactly like an unresolved member (nothing more to say here).
        return;
    }
    if (memberRef) {
        // Linking already resolved this reference -- nothing unknown about it.
        return;
    }
    const receiverType = typeInferer.getType(receiver);
    if (isBbjClass(receiverType)) {
        // A BBj receiver keeps the linking Warning for an unknown member. The one certain case is
        // a protected member of the Java class it extends, used outside (bug 35686): the scope
        // left it out, so say why.
        const javaSuper = javaSuperclassOf(receiverType, undefined);
        if (isFullyResolvedJavaClass(javaSuper) && hasCertainReceiverType(receiver)) {
            reportProtectedMember(memberCall, memberText, javaSuper, accept);
        }
        return;
    }
    if (!isFullyResolvedJavaClass(receiverType)) {
        return;
    }
    if (isUniversalObjectReceiver(receiverType)) {
        return;
    }
    if (!hasCertainReceiverType(receiver)) {
        return;
    }

    const isClassRef = isJavaClass(receiverSymbol);
    const memberTextLower = memberText.toLowerCase();
    // A bare class reference used as a method-call receiver (e.g. `BBjAPI.setClientProperty(...)`,
    // with no parentheses instantiating an object first) is accepted by the compiler for at least
    // some of BBj's Java proxy classes, and calls a real instance method -- confirmed against real
    // documentation-sample code and the live backend's own class description. Field access has no
    // such carve-out: issue #440's own regression still requires an instance field read through a
    // class reference to be flagged, so the static-only rule stays for fields only.
    // Protected members count only where BBj code may use them (bug 35686); elsewhere the scope
    // does not offer them, so the reference is unresolved and reported, saying why.
    const protectedOk = canUseProtectedMembers(memberCall, receiverType, javaInterop?.getResolvedClass('java.lang.Object'));
    const methodMatch = receiverType.methods.some(m => (protectedOk || !m.isProtected) && m.name.toLowerCase() === memberTextLower);
    if (methodMatch) {
        return;
    }
    const fieldMatch = receiverType.fields.some(f => (protectedOk || !f.isProtected) && (!isClassRef || f.isStatic) && f.name.toLowerCase() === memberTextLower);
    if (fieldMatch) {
        return;
    }
    if (reportProtectedMember(memberCall, memberText, receiverType, accept)) {
        return;
    }
    // A nested class reference (e.g. `Tree.Kind`, a real Java member class) is not a method or
    // field, and today's scope provider does not offer it -- so it is always an unresolved
    // linking Warning already, never an Error this check should add. Reporting it as an unknown
    // member would be a false positive on legitimate Java syntax this check has no business
    // judging -- report only what is certain to be missing.
    const nestedClassMatch = receiverType.classes.some(c => c.name.toLowerCase() === memberTextLower);
    if (nestedClassMatch) {
        return;
    }
    // A class-reference member that looks like a Java type name (PascalCase, e.g. `Tree.Kind`)
    // might be a real Java nested class or enum -- java-interop's JavaClass model carries no
    // nested-class membership data at all (`classes` above is always empty for a reflected
    // class), so this shape is genuinely unknowable from here, not a confirmed-missing member.
    // Nested types are only ever reached through a class reference, never an instance, so this
    // stays scoped to isClassRef. This covers both a nested type used as the receiver of a further
    // member access (`Tree.Kind.CLASS`) and a bare nested-type reference used as a value on its
    // own (assigned, passed as an argument, compared) -- the same PascalCase-name heuristic
    // `bbj-scope-local.ts`'s `isPotentiallyJavaFqn` already relies on for this class of ambiguity.
    if (isClassRef && /^[A-Z]/.test(memberText)) {
        return;
    }

    const isMethod = isMethodCall(memberCall.$container) && memberCall.$container.method === memberCall;
    const kindWord = isMethod ? 'method' : 'field';
    const prefix = isClassRef ? `Static ${kindWord}` : (kindWord === 'method' ? 'Method' : 'Field');
    accept('error', `${prefix} '${memberText}' is not defined on ${receiverType.name}`, {
        node: memberCall,
        property: 'member',
        data: { code: UNKNOWN_JAVA_MEMBER_CODE }
    });
}

export function registerUnknownJavaMemberChecks(registry: ValidationRegistry, services: BBjServices): void {
    const typeInferer = services.types.Inferer;
    const javaInterop = services.java.JavaInteropService;
    const checks: ValidationChecks<BBjAstType> = {
        MemberCall: (memberCall, accept) => checkUnknownJavaMember(memberCall, accept, typeInferer, javaInterop)
    };
    registry.register(checks);
}
