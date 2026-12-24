import { AstNode, AstUtils } from 'langium';
import { BbjClass, JavaClass, JavaMember, isBbjClass, isJavaClass } from './generated/ast.js';
import { getClass } from './bbj-nodedescription-provider.js';
import { canonicalJavaClassName } from './java-interop-cache.js';

/**
 * Where BBj code may use a protected Java member (bug 35686).
 *
 * bbjcpl accepts it when the code is written inside a BBj class whose Java superclass is, or
 * extends, the class that DECLARES the member (directly or through other BBj classes). The type
 * of the receiver does not matter. Everywhere else (a program, another BBj class) only public
 * members count. Checked with bbjcpl -t:
 * - in a class extending ArrayList, `v!.modCount` (a Vector) and `k!.removeRange` (a LinkedList)
 *   pass, because AbstractList declares both; `v!.removeRange` and `h!.modCount` (a HashMap) fail,
 *   because Vector and HashMap declare their own;
 * - in a class extending AbstractList, `a!.modCount` (an ArrayList) passes, `a!.removeRange` fails;
 * - every BBj class extends java.lang.Object, so `h!.finalize()` passes in all of them, and fails
 *   in a program;
 * - static members, and receivers that are BBj classes, follow the same rule.
 */

const MAX_DEPTH = 20;

/** The Java class a BBj class finally extends; undefined when it names none, or one that cannot be resolved. */
export function javaSuperclassOf(bbjClass: BbjClass): JavaClass | undefined {
    let current: BbjClass = bbjClass;
    const seen = new Set<BbjClass>();
    for (let depth = 0; depth < MAX_DEPTH && !seen.has(current); depth++) {
        seen.add(current);
        if (current.extends.length !== 1) {
            return undefined;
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
            return undefined;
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
 * The class that declares `member`, one of the members listed on `listedOn`. A service that does
 * not name it leaves only `listedOn` itself to go by.
 */
export function declaringClassOf(member: JavaMember, listedOn: JavaClass): string {
    return member.declaringClass ? canonicalJavaClassName(member.declaringClass) : qualifiedJavaName(listedOn);
}

/**
 * Tells which of the members listed on `listedOn` code at `node` may use: the public ones, and
 * the protected ones as described above. Without a `node` only the public ones.
 */
export function accessibleFrom(node: AstNode | undefined, listedOn: JavaClass): (member: JavaMember) => boolean {
    const enclosing = AstUtils.getContainerOfType(node, isBbjClass);
    if (!enclosing) {
        return member => !member.isProtected;
    }
    const superclasses = new Set(['java.lang.Object']);
    const javaSuper = javaSuperclassOf(enclosing);
    if (javaSuper) {
        superclasses.add(qualifiedJavaName(javaSuper));
        javaSuper.superClasses?.forEach(s => superclasses.add(canonicalJavaClassName(s)));
    }
    return member => !member.isProtected || superclasses.has(declaringClassOf(member, listedOn));
}
