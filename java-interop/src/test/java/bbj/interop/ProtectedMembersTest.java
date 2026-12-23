package bbj.interop;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;

import org.junit.jupiter.api.Test;

import bbj.interop.data.ClassInfo;
import bbj.interop.data.FieldInfo;
import bbj.interop.data.MethodInfo;

/**
 * Bug 35686: a BBj class that extends a Java class can call its protected members (engine:
 * JavaTypeBase.AccessVisitor.visitBBjType3; checked with bbjcpl on class MyList extends
 * java.util.ArrayList). The class info lists them flagged isProtected, plus the superclasses
 * the language server needs to decide where they may be used.
 */
class ProtectedMembersTest {

    private final ClassInfo arrayList = new InteropService().loadClassInfo("java.util.ArrayList");

    private List<MethodInfo> methods(ClassInfo ci, String name) {
        return ci.methods.stream().filter(m -> m.name.equals(name)).toList();
    }

    @Test
    void protectedMethodIsListedAndFlagged() {
        List<MethodInfo> removeRange = methods(arrayList, "removeRange");
        assertEquals(1, removeRange.size(), "removeRange once, though AbstractList declares it too");
        assertTrue(removeRange.get(0).isProtected);
        assertEquals("java.util.ArrayList", removeRange.get(0).declaringClass);
    }

    @Test
    void protectedMethodOfObjectIsListed() {
        assertTrue(methods(arrayList, "finalize").stream().allMatch(m -> m.isProtected));
        assertEquals(1, methods(arrayList, "finalize").size());
    }

    @Test
    void publicOverrideOfProtectedMethodIsPublicOnce() {
        // ArrayList.clone() is public and overrides the protected Object.clone().
        List<MethodInfo> clone = methods(arrayList, "clone");
        assertEquals(1, clone.size());
        assertFalse(clone.get(0).isProtected);
    }

    @Test
    void publicMethodsAreNotProtected() {
        assertFalse(methods(arrayList, "size").get(0).isProtected);
    }

    @Test
    void protectedFieldIsListedPrivateIsNot() {
        FieldInfo modCount = arrayList.fields.stream().filter(f -> f.name.equals("modCount")).findFirst().orElseThrow();
        assertTrue(modCount.isProtected);
        assertEquals("java.util.AbstractList", modCount.declaringClass);
        assertTrue(arrayList.fields.stream().noneMatch(f -> f.name.equals("size")), "private field size");
        assertTrue(methods(arrayList, "hugeLength").isEmpty(), "private static method");
    }

    @Test
    void superClassesNearestFirst() {
        assertEquals(List.of("java.util.AbstractList", "java.util.AbstractCollection", "java.lang.Object"),
            arrayList.superClasses);
    }
}
