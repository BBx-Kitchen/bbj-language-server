package p;

/** An interface: members are public unless private. */
public interface Api {
    /** An interface constant, like BBjThinClient.USER_PROPERTIES_COOKIES. */
    long MODE = 0;

    /**
     * Runs it.
     * @deprecated use start
     */
    void run();
}
