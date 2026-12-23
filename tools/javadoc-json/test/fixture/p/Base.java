package p;

/** A base class, like BBjControl. */
public abstract class Base implements Api {
    /** A public field. */
    public static final int LIMIT = 3;

    /** A protected field: a BBj subclass can read it. */
    protected int count;

    /** Package-private field: BBj code cannot read it. */
    int packageField;

    /** Private constructor: BBj code cannot call it. */
    private Base(String s) {}

    /** Protected constructor, for subclasses. */
    protected Base() {}

    /** Returns whether it is destroyed. */
    public boolean isDestroyed() { return false; }

    /** Called on an event; a BBj subclass can override it. */
    protected void onEvent() {}

    /** Package-private: BBj code cannot call it. */
    void packageOnly() {}

    /** Private: BBj code cannot call it. */
    private void hidden() {}
}
