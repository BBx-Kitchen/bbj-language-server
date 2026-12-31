import { AstNode, GenericAstNode } from "langium";
import { CommentProvider } from "langium";
import { joinContinuationLines } from "./continuation-lines.js";
import { CommentStatement, isBBjClassMember, isBbjClass, isCommentStatement } from "./generated/ast.js";

export class BBjCommentProvider implements CommentProvider {

    /**
     * The doc comment before a BBj class or class member, without inline tags that have no text
     * (`{@inheritDoc}`): Langium's `parseJSDoc` throws on them.
     */
    getComment(node: AstNode): string | undefined {
        return this.getCommentText(node)?.replace(/\{@\p{L}[\p{L}\p{N}]*[^\S\r\n]*\}/gu, '');
    }

    protected getCommentText(node: AstNode): string | undefined {
        if (isBbjClass(node)) {
            if (node.$containerProperty !== undefined && node.$containerIndex !== undefined) {
                const siblings = (node.$container as AstNode as GenericAstNode)[node.$containerProperty]
                if (Array.isArray(siblings)) {
                    // Explicitly typed: an empty array literal's element type is only inferred
                    // via control-flow "evolving array types" when noImplicitAny is on, which
                    // does not hold for every consumer of this src file (test/'s tsconfig turns
                    // it off), so the type must be spelled out rather than inferred.
                    const comments: (string | undefined)[] = []
                    for (let index = node.$containerIndex - 1; index >= 0; index--) {
                        const element = siblings[index];
                        if (isCommentStatement(element)) {
                            comments.push(cutRemKeyword(element));
                        } else {
                            break;
                        }
                    }
                    if (comments.length > 0 && comments[comments.length - 1]?.startsWith('/**')) {
                        // only return javadoc comments
                        return comments.reverse().join('\n');
                    }
                }
            }
        } else if (isBBjClassMember(node) && isBbjClass(node.$container)) {
            // Note: BBjClassMember includes VariableDecl, which is also a plain DECLARE
            // statement that can live outside a class (in a Program or method body). Only
            // treat it as a class member when its container really is a BbjClass — otherwise
            // clazz.comments / clazz.members are undefined and iterating them throws (#comment-crash).
            const untilOffset = node.$cstNode?.offset;
            const clazz = node.$container;
            const fromOffset = node.$containerIndex === 0 ? clazz.$cstNode?.offset : clazz.members[node.$containerIndex! - 1].$cstNode?.end;
            const comments: (string | undefined)[] = []
            for (const comment of clazz.comments ?? []) {
                const commentCstNode = comment.$cstNode;
                if (commentCstNode !== undefined && commentCstNode.offset < untilOffset! && commentCstNode.end > fromOffset!) {
                    const commentText = cutRemKeyword(comment);
                    if (commentText?.startsWith('/**')) {
                        if (comments.length > 0) {
                            comments.length = 0; // reset comments
                        }
                        comments.push(commentText);
                    } else if (comments.length > 0) {
                        comments.push(commentText);
                    }
                }
            };
            return comments.join('\n');
        }
        return undefined;
    }
}

function cutRemKeyword(comment: CommentStatement) {
    return joinContinuationLines(comment.$cstNode?.text ?? '').slice(3).trim();
}