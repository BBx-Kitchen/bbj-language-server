package p;

/** A base class, like BBjControl. */
public abstract class Base {
    /** Returns whether it is destroyed. */
    public boolean isDestroyed() { return false; }

    /** Called on an event; a BBj subclass can override it. */
    protected void onEvent() {}

    /** Package-private: BBj code cannot call it. */
    void packageOnly() {}

    /** Private: BBj code cannot call it. */
    private void hidden() {}
}
