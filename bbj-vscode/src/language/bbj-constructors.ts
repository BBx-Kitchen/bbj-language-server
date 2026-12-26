import { CstNode, GrammarUtils } from 'langium';
import { BbjClass, ConstructorCall, isBbjClass, isJavaClass, isMethodDecl, JavaMethod, MethodDecl } from './generated/ast.js';
import { getClass, getClassRefNode, MethodData, toMethodData } from './bbj-nodedescription-provider.js';
import { argumentTypeOf, bestOverloadCandidates, OverloadCandidate } from './bbj-overload-selector.js';
import type { TypeInferer } from './bbj-type-inferer.js';

/**
 * A BBj class's constructors: its methods named like the class, compared without case
 * (`method public Customer(BBjString id$)` in `class public Customer`).
 */
export function bbjConstructors(klass: BbjClass): MethodDecl[] {
    const name = klass.name.toLowerCase();
    return klass.members.filter((m): m is MethodDecl => isMethodDecl(m) && m.name.toLowerCase() === name);
}

/** True for a BBj method that is a constructor of its class. */
export function isBbjConstructor(method: MethodDecl): boolean {
    return isBbjClass(method.$container) && method.name.toLowerCase() === method.$container.name.toLowerCase();
}

/** The constructors a `new` call can reach, BBj or Java, each with its signature data; none for an array (`new X[3]`). */
export function constructorCandidates(call: ConstructorCall): OverloadCandidate[] {
    if (GrammarUtils.findNodeForKeyword(call.$cstNode, '[')) {
        return [];
    }
    const klass = getClass(call.klass);
    if (isBbjClass(klass)) {
        return bbjConstructors(klass).map(node => ({ node, data: toMethodData(node) }));
    }
    if (isJavaClass(klass)) {
        const simpleName = klass.name.split('.').pop() ?? klass.name;
        return (klass.constructors ?? []).map(node => ({ node, data: { ...constructorData(node), name: simpleName } }));
    }
    return [];
}

function constructorData(node: JavaMethod): MethodData {
    return { name: node.name, parameters: node.parameters ?? [], returnType: node.returnType };
}

/**
 * The constructor a `new` call selects: the only one, or the single best fit for the
 * argument types (scored like method overloads, #556). Undefined when the arguments do not
 * decide between several.
 */
export function selectedConstructor(call: ConstructorCall, inferer: TypeInferer): OverloadCandidate | undefined {
    const candidates = constructorCandidates(call);
    if (candidates.length <= 1) {
        return candidates[0];
    }
    const winners = bestOverloadCandidates(candidates, call.args.map(arg => argumentTypeOf(arg, inferer)));
    return winners.length === 1 ? winners[0] : undefined;
}

/** True when `offset` lies on the class name of a `new` call (`Customer` in `new Customer(...)`). */
export function isOnConstructorClass(call: ConstructorCall, offset: number): boolean {
    const ref: CstNode | undefined = getClassRefNode(call.klass);
    return !!ref && offset >= ref.offset && offset < ref.end;
}
