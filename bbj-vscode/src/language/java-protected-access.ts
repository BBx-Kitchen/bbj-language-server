import { AstNode, AstUtils } from 'langium';
import { BbjClass, JavaClass, isBbjClass, isJavaClass } from './generated/ast.js';
import { getClass } from './bbj-nodedescription-provider.js';
import { canonicalJavaClassName } from './java-interop-cache.js';

/**
 * Where BBj code may use a protected Java member (bug 35686).
 *
 * The engine (trunk, JavaTypeBase.getMethodAccess/getFieldAccess -> AccessVisitor.visitBBjType3)
 * grants PROTECTED access when the code is written inside a BBj class whose implementation class
 * is assignable to the receiver's Java class, that is: the BBj class extends, directly or through
 * other BBj classes, the receiver's Java class or a subclass of it. Everywhere else (a program,
 * another BBj class) only public members count. Checked with bbjcpl -t, class MyList extends
 * java.util.ArrayList: inside it `#removeRange`, `#this!.removeRange`, `#super!.removeRange`,
 * `al!.removeRange` (ArrayList), `a!.removeRange` (AbstractList), `ml!.removeRange` (MyList) and
 * `#modCount` pass; `v!.removeRange` (Vector, a sibling) fails; `ml!.removeRange` in a program or
 * another class fails. Any BBj class extends java.lang.Object, so `#clone()` passes in all of them.
 */

const MAX_DEPTH = 20;

/** The Java class a BBj class finally extends; java.lang.Object (if given) when it extends none. */
export function javaSuperclassOf(bbjClass: BbjClass, javaObject: JavaClass | undefined): JavaClass | undefined {
    let current: BbjClass = bbjClass;
    const seen = new Set<BbjClass>();
    for (let depth = 0; depth < MAX_DEPTH && !seen.has(current); depth++) {
        seen.add(current);
        if (current.extends.length !== 1) {
            return javaObject;
        }
        let superType;
        try {
            superType = getClass(current.extends[0]);
        } catch {
            return undefined; // cyclic reference while linking
        }
        if (isJavaClass(superType)) {
            return superType;
        }
        if (!isBbjClass(superType)) {
            return javaObject; // unresolvable superclass: the engine would not compile it either
        }
        current = superType;
    }
    return undefined;
}

export function qualifiedJavaName(javaClass: JavaClass): string {
    const name = canonicalJavaClassName(javaClass.name);
    return name.includes('.') || !javaClass.packageName ? name : `${javaClass.packageName}.${name}`;
}

/**
 * True when code at `node` may use protected members looked up on `receiver`: `node` is inside a
 * BBj class whose Java superclass is `receiver` or extends it.
 */
export function canUseProtectedMembers(node: AstNode, receiver: JavaClass, javaObject: JavaClass | undefined): boolean {
    const enclosing = AstUtils.getContainerOfType(node, isBbjClass);
    if (!enclosing) {
        return false;
    }
    const javaSuper = javaSuperclassOf(enclosing, javaObject);
    if (!javaSuper) {
        return false;
    }
    const receiverName = qualifiedJavaName(receiver);
    if (qualifiedJavaName(javaSuper) === receiverName || receiverName === 'java.lang.Object') {
        return true;
    }
    return (javaSuper.superClasses ?? []).some(s => canonicalJavaClassName(s) === receiverName);
}
